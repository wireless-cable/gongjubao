import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, git, root, write } from '../support/harness';
import { createArgs } from '../../../src/core/branches/create';

/**
 * Creating, checking out and deleting a branch, against a real repository and remote.
 *
 * @covers REQ-BRN-020, REQ-BRN-031
 *
 * More is reachable here than in the last two packages: REQ-BRN-020's acceptance is a
 * `git rev-parse` result, and a delete that offers a restore leaves a SHA a test can put
 * back. The dialogs — the New Branch options, the three-way question, the unmerged
 * confirmation — are modal and belong to tier 3.
 */
/** @covers REQ-BRN-050 */
describe('IT-BRN-050 — Manage Remotes refuses a URL Clone refuses', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(() => { for (const name of ['f28', 'f28b']) try { git('remote', 'remove', name); } catch { /* not added */ } });

  /** Drive Manage Remotes with `picks` for its quick picks and `typed` for its input boxes. */
  async function managing(picks: string[], typed: string[]): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, input: window.showInputBox, error: window.showErrorMessage };
    const errors: string[] = [];
    window.showQuickPick = async (items: unknown) => {
      const want = picks.shift();
      const list = (await (items as Promise<unknown[]> | unknown[])) as (string | { label: string })[];
      return list.find((item) => (typeof item === 'string' ? item : item.label) === want || (typeof item !== 'string' && want === 'ADD' && item.label.includes('Add a remote')));
    };
    window.showInputBox = async () => typed.shift();
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.manageRemotes');
    } finally {
      window.showQuickPick = saved.pick;
      window.showInputBox = saved.input;
      window.showErrorMessage = saved.error;
    }
    return errors;
  }
  const url = (name: string): string => { try { return git('remote', 'get-url', name).trim(); } catch { return ''; } };

  it('adds a plain URL (the control)', async () => {
    await managing(['ADD'], ['f28', '/tmp/f28.git']);
    assert.equal(url('f28'), '/tmp/f28.git');
  });

  it('refuses fd:: and a leading dash on add and on Edit URL, and says why', async () => {
    const errors = [
      ...await managing(['ADD'], ['f28b', 'fd::3']),
      ...await managing(['ADD'], ['f28b', '  --upload-pack=touch it-brn-050-ran']),
    ];
    assert.equal(url('f28b'), '', 'a refused URL was added');
    git('remote', 'add', 'f28', '/tmp/f28.git');
    errors.push(...await managing(['f28', 'Edit URL'], ['fd::3']), ...await managing(['f28', 'Edit push URL'], ['-x']));
    assert.equal(git('remote', 'get-url', 'f28').trim(), '/tmp/f28.git');
    assert.equal(git('remote', 'get-url', '--push', 'f28').trim(), '/tmp/f28.git');
    console.log(`IT-BRN-050 refusals: ${JSON.stringify(errors)}`);
    assert.equal(errors.length, 4, JSON.stringify(errors));
    assert.match(errors[0] ?? '', /fd::/);
    assert.match(errors[1] ?? '', /cannot start with "-"/);
  });
});

describe('IT-BRN-020 — checking out a remote branch', function () {
  this.timeout(60_000);

  const remote = (): string => `${root()}-remote.git`;
  const git0 = (...args: string[]): string => git('--git-dir', remote(), ...args);

  beforeEach(async () => {
    await reset();
    // A branch that exists only on the remote, made in the bare repository directly so
    // nothing local has ever seen it.
    if (!git0('branch', '--list', 'shared').trim()) {
      git0('branch', 'shared', 'main');
    }
    git('fetch', '-q', 'origin');
    const { repositories } = await api();
    await repositories.rescan();
  });

  afterEach(() => {
    git('checkout', '-q', 'main');
    for (const branch of ['shared', 'recovered']) {
      if (git('branch', '--list', branch).trim()) git('branch', '-D', branch);
    }
    if (git0('branch', '--list', 'shared').trim()) git0('branch', '-D', 'shared');
  });

  it('has a branch only the remote knows, which is the precondition', () => {
    assert.match(git('branch', '-r', '--list', 'origin/shared'), /origin\/shared/);
    assert.equal(git('branch', '--list', 'shared').trim(), '', 'no local branch of that name yet');
  });

  it('creates a local branch tracking the remote one', async () => {
    await vscode.commands.executeCommand('gongjubao.checkoutBranch', 'origin/shared');

    // The requirement's own acceptance, verbatim.
    assert.equal(git('rev-parse', '--abbrev-ref', 'shared@{upstream}').trim(), 'origin/shared');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'shared');
  });

  it('leaves the working tree clean doing it', async () => {
    await vscode.commands.executeCommand('gongjubao.checkoutBranch', 'origin/shared');
    assert.equal(git('status', '--porcelain').trim(), '');
  });

  /** Run `checkoutBranch` with every dialog answered by `answer`; what was said comes back. */
  async function answered(answer: string | undefined, ref = 'origin/shared'): Promise<string[]> {
    await (await api()).repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, error: window.showErrorMessage };
    const said: string[] = [];
    window.showWarningMessage = async (text: string, ...items: unknown[]) => { said.push(text); return items.find((item) => item === answer); };
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.checkoutBranch', ref);
    } finally {
      Object.assign(window, { showWarningMessage: saved.warn, showErrorMessage: saved.error });
    }
    return said;
  }

  /** `shared` checked out here with one commit origin/shared does not have. */
  function divergedHere(): string {
    git('checkout', '-q', '-b', 'shared', 'origin/shared');
    write('local.txt', 'local\n');
    git('add', '--', 'local.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'only local');
    return git('rev-parse', 'origin/shared').trim();
  }

  it('resets the branch it is on to the remote one when asked', async () => {
    // `git branch --force` refuses the current branch, and the checkout after it was a no-op that
    // succeeded: nothing was said and nothing was reset.
    const there = divergedHere();
    const said = await answered('Reset to Remote');
    assert.equal(git('rev-parse', 'HEAD').trim(), there, `shared is at origin/shared: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'shared');
  });

  it('says why when the reset is refused, and leaves the branch where it was', async () => {
    const there = divergedHere();
    const here = git('rev-parse', 'HEAD').trim();
    // A local change to a file the reset would change: `reset --keep` refuses rather than lose it.
    write('local.txt', 'edited\n');
    try {
      const said = await answered('Reset to Remote');
      assert.equal(git('rev-parse', 'HEAD').trim(), here, 'nothing moved');
      assert.notEqual(here, there, 'the control: there was somewhere to move to');
      // git's first line, the reason, not its last, the consequence.
      assert.ok(said.some((text) => text === 'Could not reset shared to origin/shared: error: Entry \'local.txt\' not uptodate. Cannot merge.'), JSON.stringify(said));
    } finally {
      git('checkout', '-q', '--', 'local.txt');
    }
  });

  it('names the worktree that holds the local branch of a remote one', async () => {
    const elsewhere = `${root()}-shared-wt`;
    divergedHere();
    git('checkout', '-q', 'main');
    git('worktree', 'add', '-q', elsewhere, 'shared');
    try {
      const said = await answered(undefined);
      assert.match(said[0] ?? '', /already checked out in a worktree/, JSON.stringify(said));
    } finally {
      git('worktree', 'remove', '--force', elsewhere);
    }
  });
});

/**
 * Recovering a branch, and a commit, after they are gone.
 *
 * @covers REQ-BRN-031, REQ-BRN-032
 */
describe('IT-BRN-031 — nothing here is unrecoverable', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
    const { repositories } = await api();
    await repositories.rescan();
  });

  afterEach(() => {
    git('checkout', '-q', 'main');
    for (const branch of ['doomed', 'recovered']) {
      if (git('branch', '--list', branch).trim()) git('branch', '-D', branch);
    }
  });

  it('restores a deleted branch to the identical SHA', () => {
    // REQ-BRN-031's acceptance. The delete flow itself is modal, so this asserts the
    // mechanism the notification's Restore action uses — the SHA is read before the
    // delete and put back after it.
    //
    // NOTE: this reads the SHA with a *different* argv from the one the product uses.
    // `BranchRemover` runs `git rev-parse --end-of-options <branch>`; the test below
    // pins what that actually returns, and it is not a SHA.
    git('branch', 'doomed');
    const sha = git('rev-parse', 'doomed').trim();
    git('branch', '-D', 'doomed');
    assert.equal(git('branch', '--list', 'doomed').trim(), '');

    git('branch', 'doomed', sha);
    assert.equal(git('rev-parse', 'doomed').trim(), sha);
  });

  it('Delete, then Restore, puts a branch back at its own commit when a tag has the same name (gifix)', async () => {
    // The SHA was read with `rev-parse <name>`, which takes the tag when both exist, so the
    // notification named the tag's commit and Restore made the branch there.
    git('tag', 'doomed', 'main');
    git('branch', 'doomed', 'main');
    git('checkout', '-q', 'doomed');
    git('commit', '-q', '--allow-empty', '-m', 'only on doomed');
    const own = git('rev-parse', 'refs/heads/doomed').trim();
    git('checkout', '-q', 'main');
    assert.notEqual(own, git('rev-parse', 'refs/tags/doomed').trim(), 'the control: the tag is elsewhere');
    const { repositories } = await api();
    await repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, warn: window.showWarningMessage, error: window.showErrorMessage };
    const told: string[] = [];
    const errors: string[] = [];
    window.showWarningMessage = async (_text: string, ...rest: unknown[]) => rest.find((item) => item === 'Delete Anyway');
    window.showInformationMessage = async (text: string, ...items: string[]) => { told.push(text); return items.find((item) => item === 'Restore'); };
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'doomed', kind: 'localBranch' });
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error });
      git('tag', '-d', 'doomed');
    }
    assert.deepEqual(errors, []);
    assert.equal(told.length, 1, JSON.stringify(told));
    assert.ok(told[0]!.includes(own.slice(0, 7)), `the notification names another commit: ${told[0]}`);
    assert.equal(git('rev-parse', 'refs/heads/doomed').trim(), own, 'Restore put the branch at the tag\'s commit');
  });

  it('leaves a discarded commit in the reflog, where the recovery view reads it', () => {
    // REQ-BRN-032's acceptance shape: a hard reset discards commits, and the prior HEAD
    // is still findable.
    const before = git('rev-parse', 'HEAD').trim();
    git('commit', '-q', '--allow-empty', '-m', 'about to be discarded');
    const discarded = git('rev-parse', 'HEAD').trim();
    git('reset', '-q', '--hard', before);

    assert.equal(git('rev-parse', 'HEAD').trim(), before);
    const reflog = git('reflog', '--date=iso-strict', '--format=%gd%x1f%H%x1f%gs', '-n', '20');
    assert.ok(reflog.includes(discarded), 'the discarded commit is still in the reflog');
    assert.match(reflog, /reset: moving to/);

    // And a branch can be made at it, which is what the view offers.
    git('branch', 'recovered', discarded);
    assert.equal(git('rev-parse', 'recovered').trim(), discarded);
  });

  /**
   * `git rev-parse --end-of-options <ref>` echoes the flag on **stdout**.
   *
   * An executable record of a defect. `rev-parse` is a plumbing command that prints back arguments it does not consume,
   * and `--end-of-options` is one of them — on success as well as on failure. Every other
   * command this extension passes it to (`for-each-ref`, `rev-list`, `log`, `branch
   * --list`, `diff`, `show-ref`, `merge-base`) consumes it silently; measured on git 2.55,
   * one by one.
   *
   * Three call sites read the result as if it were a revision:
   *
   *   src/branches/remove.ts:30   — the SHA in REQ-BRN-031's "Deleted x, which was at …"
   *                                 notification, and the argument its Restore action
   *                                 passes to `git branch`. Restore therefore always
   *                                 fails with `fatal: not a valid object name`.
   *   src/sync/update.ts:39       — the before/after revisions Update Info diffs between,
   *                                 so `git diff` exits 128 and the changed-file list is
   *                                 always empty.
   *   src/branches/checkout.ts:35 — latent only: both sides of the comparison carry the
   *                                 same wrong prefix, so `here !== there` still answers
   *                                 correctly.
   *
   * Nothing caught it because `GitExecutor.text` no longer throws on a non-zero exit,
   * `src/branches/remove.ts` and `src/sync/update.ts` are at 0% coverage, and the test
   * above reads the SHA with a working argv the product does not use.
   *
   * This test asserts git's behaviour, not ours, and so it passes on the defective tree.
   * It goes red if git ever stops echoing the flag — at which point the three sites above
   * become correct and this note can go.
   */
  it('pins the rev-parse trap the restore path falls into', () => {
    git('branch', 'doomed');
    const plain = git('rev-parse', 'doomed').trim();
    assert.match(plain, /^(?:[0-9a-f]{64}|[0-9a-f]{40})$/, 'without the flag, one line and a SHA');

    const withFlag = git('rev-parse', '--end-of-options', 'doomed');
    assert.deepEqual(
      withFlag.split('\n').filter(Boolean),
      ['--end-of-options', plain],
      'rev-parse echoes --end-of-options on stdout, ahead of the revision',
    );

    // Which is why the Restore action's own command cannot work. `restoreArgs` builds
    // exactly this argv — `['branch', '--end-of-options', branch, sha]` — so the flag is
    // in option position and the two-line string really is being read as a revision.
    assert.throws(
      () => git('branch', '--end-of-options', 'restored-from-junk', withFlag.trim()),
      /not a valid object name/,
    );

    // `--verify` is the spelling that keeps the option guard and prints only the SHA —
    // and it is also the only one that makes `GitExecutor.text`'s stated contract true.
    // Without it, `rev-parse` on a ref that does not exist echoes the *ref name* on
    // stdout, so "a probe's empty answer is the answer" is false for the one command the
    // comment on that method names first.
    assert.equal(git('rev-parse', '--verify', '--end-of-options', 'doomed').trim(), plain);

    const missing = (...args: string[]): string => {
      try {
        return git(...args);
      } catch (error) {
        // execFileSync throws on a non-zero exit; the executor does not, and returns
        // whatever reached stdout — which is what the three call sites go on to use.
        return String((error as { stdout?: string }).stdout ?? '');
      }
    };
    assert.equal(missing('rev-parse', '--verify', '--end-of-options', 'no-such-ref').trim(), '');
    assert.notEqual(missing('rev-parse', '--end-of-options', 'no-such-ref').trim(), '');
  });
});

/**
 * Without the fix, Delete Tracked Branch ran an unqualified
 * `push --delete origin rel-1.0`, which deleted the remote's tag of that name.
 *
 * @covers REQ-BRN-031
 */
describe('IT-BRN-031 — Delete Tracked Branch deletes the branch, never a tag named like it', function () {
  this.timeout(60_000);
  const remote = (): string => `${root()}-remote.git`;
  const git0 = (...args: string[]): string => git('--git-dir', remote(), ...args);
  beforeEach(async () => reset());
  afterEach(() => {
    for (const args of [['branch', '-D', 'rel-1.0'], ['--git-dir', remote(), 'branch', '-D', 'rel-1.0'], ['--git-dir', remote(), 'tag', '-d', 'rel-1.0']]) {
      try { git(...args); } catch { /* already gone */ }
    }
  });

  it('removes refs/heads/rel-1.0 at the remote and leaves its tag rel-1.0', async () => {
    git0('tag', 'rel-1.0', 'main');
    git('branch', 'rel-1.0');
    git('push', '-q', '-u', 'origin', 'refs/heads/rel-1.0:refs/heads/rel-1.0');
    const tag = git0('rev-parse', 'refs/tags/rel-1.0').trim();
    const { repositories } = await api();
    await repositories.rescan();

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, warn: window.showWarningMessage, error: window.showErrorMessage };
    window.showInformationMessage = async (_text: string, ...items: string[]) => items.find((item) => item === 'Delete Tracked Branch');
    window.showWarningMessage = async (_text: string, ...rest: unknown[]) => rest.find((item) => item === 'Delete on Remote');
    window.showErrorMessage = async () => undefined;
    try {
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'rel-1.0', kind: 'localBranch' });
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error });
    }
    assert.equal(git('branch', '--list', 'rel-1.0').trim(), '', 'the control: the local branch was deleted');
    assert.equal(git0('tag', '--list', 'rel-1.0').trim(), 'rel-1.0', 'the remote\'s tag was deleted');
    assert.equal(git0('rev-parse', 'refs/tags/rel-1.0').trim(), tag, 'the remote\'s tag moved');
    assert.equal(git0('branch', '--list', 'rel-1.0').trim(), '', 'the remote branch was not deleted');
  });

  it('refuses the remote\'s default branch before asking', async () => {
    // Deleting a local branch that tracks origin/main offered to delete main on the remote behind
    // one modal; Delete Branch on Remote refuses it, and so does this path.
    git('remote', 'set-head', 'origin', '-a');
    // From main, then tracking origin/main: merged into main whatever an earlier test left at the remote.
    git('branch', '--no-track', 'mirror-b4', 'main');
    git('branch', '-q', '--set-upstream-to=origin/main', 'mirror-b4');
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, warn: window.showWarningMessage, error: window.showErrorMessage };
    const errors: string[] = [];
    const asked: string[] = [];
    window.showInformationMessage = async (_text: string, ...items: string[]) => items.find((item) => item === 'Delete Tracked Branch');
    window.showWarningMessage = async (text: string) => { asked.push(text); return undefined; };
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'mirror-b4', kind: 'localBranch' });
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error });
    }
    console.log(`IT-BRN-031 default branch: ${JSON.stringify({ asked, errors })}`);
    const left = git('branch', '--list', 'mirror-b4').trim();
    if (left) git('branch', '-D', 'mirror-b4');
    assert.equal(left, '', `the control: the local branch was deleted: ${JSON.stringify({ asked, errors })}`);
    assert.deepEqual(asked, [], 'it asked to delete the remote\'s default branch');
    assert.ok(errors.some((text) => text.includes('origin/HEAD')), JSON.stringify(errors));
    assert.ok(git0('rev-parse', '--verify', '-q', 'refs/heads/main').trim() !== '', 'the remote\'s main was deleted');
  });
});

/**
 * Without the fix, New Branch with *Check out after creating* sent
 * `checkout -b --end-of-options <name>`, which git refused every time. Every form `createArgs`
 * builds is run against the scratch repository here, because only running it says it works.
 *
 * @covers REQ-BRN-010
 */
describe('IT-BRN-010 — every New Branch argument list creates the branch', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(() => {
    git('checkout', '-q', 'main');
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
      try { git('branch', '-D', name); } catch { /* not created */ }
    }
  });

  it('checks out and creates, with and without overwrite and a start point, and refuses an option-like name', () => {
    const forms: [string, Record<string, unknown>][] = [
      ['a', { checkout: true }], ['b', { checkout: true, overwrite: true }], ['c', { checkout: true, track: false, startPoint: 'main' }],
      ['d', {}], ['e', { overwrite: true }], ['f', { track: false, startPoint: 'main' }],
    ];
    for (const [name, request] of forms) {
      git('checkout', '-q', 'main');
      git(...createArgs({ name, ...request }));
      assert.equal(git('rev-parse', '--verify', `refs/heads/${name}`).trim(), git('rev-parse', 'main').trim(), name);
    }
    assert.equal(git('branch', '--show-current').trim(), 'main');
    git(...createArgs({ name: 'a', checkout: true, overwrite: true }));
    assert.equal(git('branch', '--show-current').trim(), 'a', 'the checkout form did not check the branch out');
    // A name that looks like an option is the value of -b, which git refuses as a branch name.
    assert.throws(() => git(...createArgs({ name: '-x', checkout: true })), /not a valid branch name/);
  });
});

