import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { reset, waitFor, git, root } from '../support/harness';
import {
  LOCAL_BRANCH_ACTIONS, REMOTE_BRANCH_ACTIONS, TAG_ACTIONS,
} from '../../../src/core/log/commit-menu';

/**
 * A ref chip's menu runs something, and runs it on that ref.
 *
 * @covers REQ-LOG-121
 *
 * **The whole menu was inert.** The log built a chip's menu with `hash: <the ref name>`, the
 * webview posted it back as `invoke`, and the extension's guard checked `hash` against a
 * *commit hash* — `isCommitHash('origin/main')` is false — so every row was refused with a
 * console warning and nothing else. Ten of the rows named commands nobody had registered on
 * top of that, and the log greyed those with *"… is not available in this build yet"*, which
 * is the stub-behind-a-tooltip REQ-LOG-121 forbids.
 */
describe('IT-LOG-121 — the ref chip menu reaches a command, with its ref', function () {
  this.timeout(60_000);

  beforeEach(async () => reset());

  const quietly = (...args: string[]): void => {
    try {
      git(...args);
    } catch {
      // Nothing of that kind to undo.
    }
  };

  afterEach(() => {
    quietly('checkout', '-q', '--force', 'main');
    for (const branch of ['chip', 'chip-renamed']) quietly('branch', '-D', branch);
    quietly('tag', '-d', 'chip-tag');
  });

  it('registers every command all three chip menus name', async () => {
    // REQ-LOG-121: "every row MUST name a command the manifest contributes and the extension
    // registers". Read out of the running host, because contributed and registered are two
    // different claims and the row is shown either way.
    const registered = new Set(await vscode.commands.getCommands(true));
    assert.ok(registered.has('gongjubao.showBranches'), 'the extension did not activate');

    const rows = [...LOCAL_BRANCH_ACTIONS, ...REMOTE_BRANCH_ACTIONS, ...TAG_ACTIONS];
    const missing = [...new Set(rows.map((row) => row.id))].filter((id) => !registered.has(id));
    assert.deepEqual(missing, [], `chip rows with no command: ${missing.join(', ')}`);
  });

  it('renames the branch the chip names, not one it asked about', async () => {
    // REQ-LOG-121's acceptance in the shape tier 2 can drive: the command is given a ref and
    // must act on **that** ref. `rename` is the one whose only other input is a name, so a
    // command that ignored its argument would rename whatever is checked out — which here is
    // `main`, and the assertion below is what catches that.
    git('branch', 'chip');
    const before = git('rev-parse', '--abbrev-ref', 'HEAD').trim();

    const window = vscode.window as unknown as Record<string, unknown>;
    const input = window.showInputBox;
    window.showInputBox = async () => 'chip-renamed';
    try {
      await vscode.commands.executeCommand('gongjubao.renameBranch',
        { name: 'chip', kind: 'localBranch' });
      await waitFor(() => git('branch', '--list', 'chip-renamed').trim() !== '',
        'the named branch to be renamed');
    } finally {
      window.showInputBox = input;
    }

    assert.equal(git('branch', '--list', 'chip').trim(), '', 'the old name is still there');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), before,
      'the checked-out branch was renamed instead of the one the chip named');
  });

  it('deletes the tag the chip names', async () => {
    git('tag', 'chip-tag');
    assert.ok(git('tag', '--list').includes('chip-tag'), 'the control: the tag exists');

    await vscode.commands.executeCommand('gongjubao.deleteTag', { name: 'chip-tag', kind: 'tag' });
    await waitFor(() => !git('tag', '--list').includes('chip-tag'), 'the tag to be deleted');
  });

  it('opens the branches popup when invoked with no ref, as the palette does', async () => {
    // REQ-LOG-121's constraint: these stay invocable with no argument. Asserted through
    // `createQuickPick`, which is what the popup builds — and **not awaited**: the popup's
    // promise resolves when the user dismisses it, so awaiting the command here is a
    // sixty-second timeout rather than a test. That is how the first version of this failed.
    const window = vscode.window as unknown as Record<string, unknown>;
    const create = window.createQuickPick as () => vscode.QuickPick<vscode.QuickPickItem>;
    let opened: vscode.QuickPick<vscode.QuickPickItem> | null = null;
    window.createQuickPick = () => {
      const picker = create();
      opened = picker;
      return picker;
    };
    try {
      void vscode.commands.executeCommand('gongjubao.renameBranch');
      await waitFor(() => opened !== null, 'the branches popup to open with no ref given');
    } finally {
      window.createQuickPick = create;
      // Dismissed explicitly rather than on a timer: the popup's promise settles when it
      // hides, and a picker left on screen is state the next suite in this label inherits.
      (opened as vscode.QuickPick<vscode.QuickPickItem> | null)?.hide();
    }
  });
});

/**
 * Deleting a branch on the remote.
 *
 * @covers REQ-BRN-033
 *
 * REQ-BRN-031 offers remote deletion only after a local delete, so a remote branch with no
 * local counterpart — every remote branch the user has not checked out — could not be deleted
 * at all. Run against the `scratch` workspace's real `origin`, because the claim that git
 * takes the remote-tracking ref with it is a claim about git.
 */
describe('IT-BRN-034 — deleting a remote branch', function () {
  this.timeout(60_000);

  /** git in the bare remote, named: Git 3.0 finds no bare repository by itself (`safe.bareRepository`). */
  const away = (gitDir: string, ...args: string[]): string =>
    execFileSync('git', ['--git-dir', gitDir, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });

  beforeEach(async () => reset());

  afterEach(() => {
    for (const args of [['push', '-q', '--delete', 'origin', 'refs/heads/gone'],
      ['branch', '-D', 'tracks-gone']]) {
      try {
        git(...args);
      } catch {
        // Already in that state.
      }
    }
  });

  it('removes it from the remote and from the remote-tracking refs, with no prune', async () => {
    git('push', '-q', 'origin', 'HEAD:refs/heads/gone');
    git('fetch', '-q', 'origin');
    git('branch', '--track', 'tracks-gone', 'origin/gone');
    assert.ok(git('branch', '-r').includes('origin/gone'), 'the control: it is there to delete');

    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const shown: string[] = [];
    window.showWarningMessage = async (text: string, ..._rest: unknown[]) => {
      shown.push(text);
      return 'Delete on Remote';
    };
    try {
      await vscode.commands.executeCommand('gongjubao.deleteRemoteBranch',
        { name: 'origin/gone', kind: 'remoteBranch' });
      await waitFor(() => !git('branch', '-r').includes('origin/gone'),
        'the remote branch to go, without a prune');
    } finally {
      window.showWarningMessage = warn;
    }

    // Gone on the far side too, which is the half `git branch -r` alone would not prove.
    assert.ok(!away(`${root()}-remote.git`, 'branch', '--list').includes('gone'));
    // REQ-BRN-033: the local branch tracking it is left alone, and the confirmation said so.
    assert.ok(git('branch', '--list', 'tracks-gone').trim() !== '', 'the local branch was deleted too');
    assert.ok(shown.some((text) => /origin/.test(text) && /gone/.test(text)),
      `the confirmation named neither half: ${JSON.stringify(shown)}`);
    assert.ok(shown.some((text) => text.includes('tracks-gone')),
      `the confirmation did not say which local branch is left behind: ${JSON.stringify(shown)}`);
  });

  it('deletes the remote\'s own branch under a non-default fetch refspec, not the one its name splits to', async () => {
    // `teamr` fetches refs/heads/* into refs/remotes/teamr/team/*, so
    // teamr/team/foo is the remote's foo. The remote's team/foo is the decoy the split would delete.
    const bare = `${root()}-remote.git`;
    git('push', '-q', 'origin', 'HEAD:refs/heads/foo', 'HEAD:refs/heads/team/foo');
    git('remote', 'add', 'teamr', bare);
    try {
      git('config', '--replace-all', 'remote.teamr.fetch', '+refs/heads/*:refs/remotes/teamr/team/*');
      git('fetch', '-q', 'teamr');
      assert.ok(git('for-each-ref', 'refs/remotes/teamr/team/foo').trim() !== '', 'the control: the ref to delete is there');
      const window = vscode.window as unknown as Record<string, unknown>;
      const warn = window.showWarningMessage;
      const shown: string[] = [];
      window.showWarningMessage = async (text: string, ...rest: unknown[]) => { shown.push(text); return rest.find((item) => item === 'Delete on Remote'); };
      try {
        await vscode.commands.executeCommand('gongjubao.deleteRemoteBranch', { name: 'teamr/team/foo', kind: 'remoteBranch' });
      } finally {
        window.showWarningMessage = warn;
      }
      const left = away(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads/');
      console.log(`IT-BRN-034 c5 refspec: ${JSON.stringify({ shown, left })}`);
      assert.doesNotMatch(left, /^refs\/heads\/foo$/m, 'the remote\'s foo was not deleted');
      assert.match(left, /^refs\/heads\/team\/foo$/m, 'the wrong branch, team/foo, was deleted');
      assert.ok(shown.some((text) => text.startsWith('Delete foo on teamr?')), JSON.stringify(shown));
    } finally {
      git('remote', 'remove', 'teamr');
      for (const ref of ['refs/heads/foo', 'refs/heads/team/foo']) try { away(bare, 'update-ref', '-d', ref); } catch { /* gone */ }
    }
  });

  it('says so when no default branch is recorded for the remote', async () => {
    git('push', '-q', 'origin', 'HEAD:refs/heads/gone');
    git('fetch', '-q', 'origin');
    try { git('remote', 'set-head', 'origin', '-d'); } catch { /* none recorded */ }
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const details: string[] = [];
    window.showWarningMessage = async (_text: string, options?: { detail?: string }) => { details.push(options?.detail ?? ''); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.deleteRemoteBranch', { name: 'origin/gone', kind: 'remoteBranch' });
    } finally {
      window.showWarningMessage = warn;
    }
    console.log(`IT-BRN-034 c5 no HEAD: ${JSON.stringify(details)}`);
    assert.ok(details.some((detail) => detail.includes('origin has no recorded default branch here')), JSON.stringify(details));
    assert.ok(git('branch', '-r').includes('origin/gone'), 'the control: declined, nothing deleted');
  });

  it('refuses the remote\'s default branch, and names the reason', async () => {
    git('remote', 'set-head', 'origin', '-a');
    assert.match(git('symbolic-ref', 'refs/remotes/origin/HEAD'), /refs\/remotes\/origin\/main/);

    const window = vscode.window as unknown as Record<string, unknown>;
    const error = window.showErrorMessage;
    const warn = window.showWarningMessage;
    const shown: string[] = [];
    let confirmations = 0;
    window.showErrorMessage = async (text: string) => {
      shown.push(text);
      return undefined;
    };
    window.showWarningMessage = async () => {
      confirmations += 1;
      return undefined;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.deleteRemoteBranch',
        { name: 'origin/main', kind: 'remoteBranch' });
    } finally {
      window.showErrorMessage = error;
      window.showWarningMessage = warn;
    }

    assert.equal(confirmations, 0, 'it asked before refusing, so the refusal is not a refusal');
    assert.ok(shown.some((text) => text.includes('origin/HEAD')),
      `nothing named the reason: ${JSON.stringify(shown)}`);
    assert.ok(git('branch', '-r').includes('origin/main'), 'it deleted it anyway');
  });
});
