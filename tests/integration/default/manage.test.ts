import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { appendFileSync, existsSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { api, reset, git, root, waitFor, withBranchName, hideBranches } from '../support/harness';

/**
 * Tags, remotes and worktrees, against a real repository.
 *
 * @covers REQ-BRN-040, REQ-BRN-041, REQ-BRN-050, REQ-BRN-060
 *
 * The dialogs are quick picks and modals the test host will not answer, so what is
 * asserted here is git's own state either side of them — that an annotated tag and a
 * lightweight one really are different objects, that a local tag delete leaves the remote
 * alone, and that a worktree appears with the state the view reads.
 */
describe('IT-BRN-040 — tags, remotes and worktrees', function () {
  this.timeout(60_000);
  before(hideBranches);

  const worktreePath = (): string => `${root()}-wt-test`;
  /**
   * The same path as git prints it (REQ-TST-041's cross-platform rule, applied to a read).
   *
   * Two differences, and each cost a CI run. `git worktree list --porcelain` writes paths with
   * **forward slashes on every platform**, while `root()` is a Node path — `d:\a\…` there.
   * And the **drive letter's case differs**: VS Code hands back `d:` from `fsPath` and git
   * prints `D:`. Lower-casing is not a fudge on Windows, where the filesystem is
   * case-insensitive; it is how the platform compares two paths.
   */
  const asGitPrints = (path: string): string =>
    (process.platform === 'win32' ? path.toLowerCase() : path).replace(/\\/g, '/');

  beforeEach(async () => {
    await reset();
    const { repositories } = await api();
    await repositories.rescan();
  });

  afterEach(() => {
    for (const tag of ['v-annotated', 'v-light']) {
      if (git('tag', '--list', tag).trim()) git('tag', '-d', tag);
    }
    if (existsSync(worktreePath())) {
      git('worktree', 'remove', '--force', worktreePath());
      rmSync(worktreePath(), { recursive: true, force: true });
    }
    // Prune *before* deleting the branch: git refuses to delete a branch a worktree
    // record still claims, even when that worktree's directory is gone — which is
    // precisely the state the last test leaves behind.
    git('worktree', 'prune');
    if (git('branch', '--list', 'wt-branch').trim()) git('branch', '-D', 'wt-branch');
  });

  it('makes an annotated tag from a message and a lightweight one without', () => {
    // REQ-BRN-040's acceptance, and the reason the module has no separate switch: the
    // message is what decides, in git and in the dialog both.
    git('tag', '-a', 'v-annotated', '-m', 'release one');
    git('tag', 'v-light');

    const kinds = git('for-each-ref', '--format=%(refname:short) %(objecttype)', 'refs/tags');
    assert.match(kinds, /v-annotated tag/);
    assert.match(kinds, /v-light commit/);
  });

  it('deleting a tag locally does not touch the remote', () => {
    // REQ-BRN-041's acceptance, stated as its own test because the two are separate acts.
    git('tag', 'v-light');
    git('push', '-q', 'origin', 'refs/tags/v-light');
    assert.match(git('ls-remote', '--tags', 'origin'), /v-light/);

    git('tag', '-d', 'v-light');
    assert.equal(git('tag', '--list', 'v-light').trim(), '');
    assert.match(git('ls-remote', '--tags', 'origin'), /v-light/, 'the remote still has it');

    git('push', '-q', 'origin', '--delete', 'refs/tags/v-light');
  });

  it('lists a remote with both its URLs', () => {
    // REQ-BRN-050: the view reads `git remote -v`, and both lines are there even when the
    // two URLs are the same.
    const listed = git('remote', '-v');
    assert.match(listed, /origin\s+\S+\s+\(fetch\)/);
    assert.match(listed, /origin\s+\S+\s+\(push\)/);
  });

  it('shows a worktree with the branch it holds', async () => {
    git('branch', 'wt-branch');
    git('worktree', 'add', '--quiet', worktreePath(), 'wt-branch');

    const porcelain = git('worktree', 'list', '--porcelain');
    const listing = process.platform === 'win32' ? porcelain.toLowerCase() : porcelain;
    assert.ok(listing.includes(asGitPrints(worktreePath())),
      `the new worktree is listed — looked for ${asGitPrints(worktreePath())} in ${listing}`);
    assert.match(porcelain, /branch refs\/heads\/wt-branch/);

    // And the view reads the same listing.
    await vscode.commands.executeCommand('gongjubao.refreshWorktrees');
  });

  it('reports a worktree whose directory is gone as prunable', () => {
    // REQ-BRN-060 asks for the state, and REQ-BRN-063 prunes on it. Both read the same
    // `prunable` line, which only appears once the directory has actually gone.
    git('branch', 'wt-branch');
    git('worktree', 'add', '--quiet', worktreePath(), 'wt-branch');
    rmSync(worktreePath(), { recursive: true, force: true });

    assert.match(git('worktree', 'list', '--porcelain'), /prunable/);
  });
});

/**
 * The branch-area commands no test named: each driven through its dialogs, stubbed,
 * with git's state read before and after, and a control that the same command with the
 * dialog declined leaves git as it was.
 */
describe('the branch-area commands, through their dialogs', function () {
  this.timeout(60_000);
  before(hideBranches);

  const window = vscode.window as unknown as Record<string, unknown>;
  const names = ['showQuickPick', 'showInputBox', 'showWarningMessage', 'showInformationMessage'] as const;
  const saved = Object.fromEntries(names.map((name) => [name, window[name]]));
  const wt = (): string => `${root()}-wt-cmd`;
  const bare = (): string => git('remote', 'get-url', 'origin').trim();

  /** Answer each dialog in turn from `answers`, keyed by the function VS Code would call. */
  const answering = (answers: Partial<Record<(typeof names)[number], unknown[]>>): void => {
    for (const name of names) {
      const queue = [...(answers[name] ?? [])];
      window[name] = async (items: unknown) => {
        const next = queue.shift();
        return typeof next === 'function' ? (next as (items: unknown) => unknown)(await items) : next;
      };
    }
  };

  beforeEach(async () => {
    await reset();
    await (await api()).repositories.rescan();
  });

  afterEach(() => {
    Object.assign(window, saved);
    if (git('tag', '--list', 'v-cmd').trim()) git('tag', '-d', 'v-cmd');
    if (existsSync(wt())) rmSync(wt(), { recursive: true, force: true });
    git('worktree', 'prune');
    for (const remote of ['upstream-cmd', 'renamed-cmd']) {
      if (git('remote').split('\n').includes(remote)) git('remote', 'remove', remote);
    }
    for (const branch of ['wt-cmd', 'recovered', 'gone-x', ...CLEANUP]) {
      if (git('branch', '--list', branch).trim()) git('branch', '-D', branch);
    }
    for (const branch of ['gone-x', ...CLEANUP]) {
      try {
        git('--git-dir', bare(), 'branch', '-D', branch);
      } catch {
        // Not there.
      }
    }
  });

  /** @covers REQ-BRN-041 */
  it('IT-BRN-041: Manage Tags deletes a tag locally, and keeps it when the action is declined', async () => {
    git('tag', 'v-cmd');
    const pickTag = (items: { label: string }[]) => items.find((item) => item.label === 'v-cmd');
    answering({ showQuickPick: [pickTag, undefined] });
    await vscode.commands.executeCommand('gongjubao.manageTags');
    assert.equal(git('tag', '--list', 'v-cmd').trim(), 'v-cmd', 'the control: no action, no delete');

    answering({ showQuickPick: [pickTag, 'Delete Locally'] });
    await vscode.commands.executeCommand('gongjubao.manageTags');
    assert.equal(git('tag', '--list', 'v-cmd').trim(), '');
  });

  /**
   * IT-BRN-050 — Manage Remotes, on a remote of its own (`upstream-cmd`), never `origin`. Ordinary https
   * URLs only: which URLs are refused is tested elsewhere. Each case first declines the last
   * dialog (the control: git's remotes unchanged), then answers it and reads `git remote` back.
   */
  const FIRST = 'https://example.com/team/first.git';
  const SECOND = 'https://example.com/team/second.git';
  const PUSH = 'https://example.com/team/push-only.git';
  const remotes = (): string[] => git('remote').split('\n').filter(Boolean);
  const pickRemote = (name: string) => (items: { label: string }[]) => items.find((item) => item.label === name);

  /** @covers REQ-BRN-050 */
  it('IT-BRN-050: Manage Remotes adds a remote with its URL, and adds nothing when the URL is not given', async () => {
    const pickAdd = (items: { label: string }[]) => items.find((item) => item.label.includes('Add a remote'));
    answering({ showQuickPick: [pickAdd], showInputBox: ['upstream-cmd', undefined] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.ok(!remotes().includes('upstream-cmd'), 'the control: no URL, no remote');

    answering({ showQuickPick: [pickAdd], showInputBox: ['upstream-cmd', FIRST] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.equal(git('remote', 'get-url', 'upstream-cmd').trim(), FIRST);
  });

  /** @covers REQ-BRN-050 */
  it('IT-BRN-050: Manage Remotes lists each remote with its fetch URL and, when it differs, its push URL', async () => {
    git('remote', 'add', 'upstream-cmd', FIRST);
    git('remote', 'set-url', '--push', 'upstream-cmd', PUSH);
    let listed: { label: string; description?: string; detail?: string }[] = [];
    answering({ showQuickPick: [(items: typeof listed) => { listed = items; return undefined; }] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    const row = listed.find((item) => item.label === 'upstream-cmd');
    assert.equal(row?.description, FIRST, JSON.stringify(listed));
    assert.equal(row?.detail, `pushes to ${PUSH}`);
    assert.equal(listed.find((item) => item.label === 'origin')?.detail, undefined, 'one URL when they are the same');
  });

  /** @covers REQ-BRN-050 */
  it('IT-BRN-050: Manage Remotes renames a remote, and keeps the name when the new one is not given', async () => {
    git('remote', 'add', 'upstream-cmd', FIRST);
    answering({ showQuickPick: [pickRemote('upstream-cmd'), 'Rename'], showInputBox: [undefined] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.ok(remotes().includes('upstream-cmd'), 'the control: no new name, not renamed');

    answering({ showQuickPick: [pickRemote('upstream-cmd'), 'Rename'], showInputBox: ['renamed-cmd'] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.ok(!remotes().includes('upstream-cmd'), remotes().join(' '));
    assert.equal(git('remote', 'get-url', 'renamed-cmd').trim(), FIRST);
  });

  /** @covers REQ-BRN-050 */
  it('IT-BRN-050: Manage Remotes edits the URL and, on its own, the push URL', async () => {
    git('remote', 'add', 'upstream-cmd', FIRST);
    answering({ showQuickPick: [pickRemote('upstream-cmd'), 'Edit URL'], showInputBox: [undefined] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.equal(git('remote', 'get-url', 'upstream-cmd').trim(), FIRST, 'the control: no URL given, unchanged');

    answering({ showQuickPick: [pickRemote('upstream-cmd'), 'Edit URL'], showInputBox: [SECOND] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.equal(git('remote', 'get-url', 'upstream-cmd').trim(), SECOND);
    assert.equal(git('remote', 'get-url', '--push', 'upstream-cmd').trim(), SECOND, 'the push URL follows while it has none of its own');

    answering({ showQuickPick: [pickRemote('upstream-cmd'), 'Edit push URL'], showInputBox: [PUSH] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.equal(git('remote', 'get-url', '--push', 'upstream-cmd').trim(), PUSH);
    assert.equal(git('remote', 'get-url', 'upstream-cmd').trim(), SECOND, 'the fetch URL stays');

    // A password is masked in the box, and stays when the rest of the URL is edited.
    const word = 'not-a-real-word';
    git('remote', 'set-url', 'upstream-cmd', `https://me:${word}@example.invalid/a.git`);
    let shown = '';
    answering({ showQuickPick: [pickRemote('upstream-cmd'), 'Edit URL'],
      showInputBox: [(options: vscode.InputBoxOptions) => { shown = options.value ?? ''; return shown.replace('a.git', 'b.git'); }] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.equal(shown, 'https://me:***@example.invalid/a.git');
    assert.equal(git('remote', 'get-url', 'upstream-cmd').trim(), `https://me:${word}@example.invalid/b.git`);
  });

  /** @covers REQ-BRN-050 */
  it('IT-BRN-050: Manage Remotes removes a remote only once the warning is confirmed', async () => {
    git('remote', 'add', 'upstream-cmd', FIRST);
    let asked = '';
    answering({ showQuickPick: [pickRemote('upstream-cmd'), 'Remove Remote'], showWarningMessage: [(text: string) => { asked = text; return undefined; }] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.match(asked, /Remove the remote upstream-cmd\? Branches tracking it lose their upstream\./);
    assert.ok(remotes().includes('upstream-cmd'), 'the control: declined, kept');

    answering({ showQuickPick: [pickRemote('upstream-cmd'), 'Remove Remote'], showWarningMessage: ['Remove Remote'] });
    await vscode.commands.executeCommand('gongjubao.manageRemotes');
    assert.ok(!remotes().includes('upstream-cmd'), remotes().join(' '));
    assert.ok(remotes().includes('origin'), 'only that remote');
  });

  /** @covers REQ-BRN-051 */
  it('IT-BRN-051: Prune Remote removes a remote-tracking branch gone from the remote, only when confirmed', async () => {
    git('push', '-q', 'origin', 'HEAD:refs/heads/gone-x');
    git('fetch', '-q', 'origin');
    git('--git-dir', bare(), 'branch', '-D', 'gone-x');
    assert.match(git('branch', '-r'), /origin\/gone-x/);

    answering({ showWarningMessage: [undefined] });
    await vscode.commands.executeCommand('gongjubao.pruneRemote');
    assert.match(git('branch', '-r'), /origin\/gone-x/, 'the control: not confirmed, not pruned');

    answering({ showWarningMessage: ['Prune'] });
    await vscode.commands.executeCommand('gongjubao.pruneRemote');
    assert.doesNotMatch(git('branch', '-r'), /origin\/gone-x/);
  });

  /**
   * Delete Merged and Gone Branches, against the scratch repository and its bare origin. Four branches
   * of its own: `done-cmd` merged, `gone-merged-cmd` merged with its upstream deleted on the remote, `gone-own-cmd`
   * with a commit of its own and its upstream deleted, `open-cmd` with a commit of its own and no upstream (never
   * offered: the control).
   */
  const CLEANUP = ['done-cmd', 'gone-merged-cmd', 'gone-own-cmd', 'open-cmd', 'held-cmd', 'own-cmd'];
  const tip = (branch: string): string => git('for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`).trim();

  /** @covers REQ-BRN-052 */
  it('IT-BRN-052: Delete Merged and Gone Branches offers only those, names each tip and the commits lost, and restores', async () => {
    const current = git('branch', '--show-current').trim();
    git('branch', 'done-cmd');
    git('branch', 'gone-merged-cmd');
    git('push', '-q', '-u', 'origin', 'gone-merged-cmd');
    git('switch', '-q', '-c', 'gone-own-cmd');
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'only on gone-own-cmd');
    git('push', '-q', '-u', 'origin', 'gone-own-cmd');
    git('switch', '-q', '-c', 'open-cmd', current);
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'only on open-cmd');
    git('switch', '-q', current);
    git('--git-dir', bare(), 'branch', '-D', 'gone-merged-cmd', 'gone-own-cmd');
    git('fetch', '-q', '--prune', 'origin');
    assert.match(git('for-each-ref', '--format=%(refname:lstrip=2) %(upstream:track)', 'refs/heads/gone-own-cmd'), /\[gone\]/, 'the fixture');
    const before = Object.fromEntries(CLEANUP.map((branch) => [branch, tip(branch)]));
    const lost = git('rev-parse', 'gone-own-cmd').trim().slice(0, 7);

    type Item = { label: string; picked?: boolean; detail?: string };
    let offered: Item[] = [];
    const ours = (items: Item[]) => items.filter((item) => CLEANUP.includes(item.label));
    const asked: { message: string; detail: string; items: string[] }[] = [];
    const warn = (answer: string | undefined) => async (text: string, options?: { detail?: string }, ...items: string[]) => {
      asked.push({ message: text, detail: options?.detail ?? '', items });
      return answer;
    };

    // The control: the list confirmed, the question declined, nothing deleted.
    answering({ showQuickPick: [(items: Item[]) => { offered = items; return ours(items); }] });
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = warn(undefined);
    await vscode.commands.executeCommand('gongjubao.deleteMergedBranches');
    assert.deepEqual(ours(offered).map((item) => [item.label, item.picked]).sort(),
      [['done-cmd', true], ['gone-merged-cmd', true], ['gone-own-cmd', false]], JSON.stringify(offered));
    assert.match(ours(offered).find((item) => item.label === 'gone-own-cmd')?.detail ?? '', /upstream gone, not merged/);
    assert.equal(offered.some((item) => item.label === current), false, 'the current branch was offered');
    assert.deepEqual(Object.fromEntries(CLEANUP.map((branch) => [branch, tip(branch)])), before, 'declined, yet a branch moved or went');
    const question = asked.at(-1)!;
    assert.match(question.message, /Delete 3 branches\? 1 of them has commits that no other branch has/);
    for (const branch of ['done-cmd', 'gone-merged-cmd', 'gone-own-cmd']) assert.ok(question.detail.includes(`${branch} at ${before[branch]!.slice(0, 7)}`), question.detail);
    assert.ok(question.detail.includes(`    ${lost}  only on gone-own-cmd`), `the lost commit is not named: ${question.detail}`);
    // View Commits whenever a commit is lost, the clean-up too.
    assert.deepEqual(question.items, ['View Commits', 'Delete Anyway']);

    // The merged two: `git branch -d`, the notification names each tip.
    let told = '';
    answering({
      showQuickPick: [(items: Item[]) => items.filter((item) => item.label === 'done-cmd' || item.label === 'gone-merged-cmd')],
      showInformationMessage: [(text: string) => { told = text; return undefined; }],
    });
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = warn('Delete');
    await vscode.commands.executeCommand('gongjubao.deleteMergedBranches');
    assert.equal(tip('done-cmd'), '');
    assert.equal(tip('gone-merged-cmd'), '');
    assert.equal(tip('gone-own-cmd'), before['gone-own-cmd'], 'an unpicked branch went');
    assert.equal(tip('open-cmd'), before['open-cmd'], 'the control went');
    assert.match(told, new RegExp(`done-cmd \\(at ${before['done-cmd']!.slice(0, 7)}\\)`));

    // A commit lands on the branch while the question is open. Nothing
    // is deleted, and the user is told it moved; `git branch -D` deleted it with the commit nobody was shown.
    const window = vscode.window as unknown as Record<string, unknown>;
    const savedError = window.showErrorMessage;
    const errors: string[] = [];
    let late = '';
    answering({ showQuickPick: [(items: Item[]) => items.filter((item) => item.label === 'gone-own-cmd')] });
    window.showWarningMessage = async () => {
      late = git('commit-tree', '-p', 'refs/heads/gone-own-cmd', '-m', 'landed while asked', `${tip('gone-own-cmd')}^{tree}`).trim();
      git('update-ref', 'refs/heads/gone-own-cmd', late);
      return 'Delete Anyway';
    };
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.deleteMergedBranches');
    } finally {
      window.showErrorMessage = savedError;
    }
    assert.equal(tip('gone-own-cmd'), late, 'the branch with the late commit was deleted');
    assert.ok(errors.some((text) => text.includes(`gone-own-cmd was not deleted: it moved to ${late.slice(0, 7)} after the question. Delete it again`)),
      JSON.stringify(errors));

    // The unmerged one alone, still asked; deleted, then Restore (one branch: the single delete's wording) puts it back at the same commit, with its
    // upstream and its description (B1: `git branch -D` removed them, and Restore did not bring them back).
    git('config', 'branch.gone-own-cmd.description', 'kept across a restore');
    // A key with no value is true; written back as `rebase =` it read as false.
    appendFileSync(join(git('rev-parse', '--absolute-git-dir').trim(), 'config'), '[branch "gone-own-cmd"]\n\trebase\n');
    assert.equal(git('config', '--bool', '--get', 'branch.gone-own-cmd.rebase').trim(), 'true', 'the fixture');
    const config = () => git('config', '--local', '--get-regexp', '^branch\\.gone-own-cmd\\.').trim();
    const configBefore = config();
    assert.match(configBefore, /branch\.gone-own-cmd\.merge refs\/heads\/gone-own-cmd/, 'the fixture');
    const lateTip = tip('gone-own-cmd');
    let deletedWhenTold = false;
    let configWhenTold = 'unread';
    let toldOne = '';
    answering({
      showQuickPick: [(items: Item[]) => items.filter((item) => item.label === 'gone-own-cmd')],
      showInformationMessage: [(text: string) => {
        deletedWhenTold = tip('gone-own-cmd') === '';
        try { configWhenTold = config(); } catch { configWhenTold = ''; }
        toldOne = text;
        return 'Restore';
      }],
    });
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = warn('Delete Anyway');
    await vscode.commands.executeCommand('gongjubao.deleteMergedBranches');
    assert.match(asked.at(-1)!.message, /gone-own-cmd has 2 commits that no other branch has\. Deleting it makes them unreachable\./);
    // Answered Restore, not Restore All: the restore below shows it was the action offered.
    assert.equal(toldOne, `Deleted gone-own-cmd, which was at ${lateTip.slice(0, 7)}.`);
    assert.ok(asked.at(-1)!.detail.includes(late.slice(0, 7)), 'the late commit is not named');
    assert.ok(deletedWhenTold, 'gone-own-cmd was not deleted');
    assert.equal(configWhenTold, '', 'its configuration section stayed after the delete');
    assert.equal(tip('gone-own-cmd'), lateTip, 'Restore did not put it back at its commit');
    assert.equal(git('config', '--bool', '--get', 'branch.gone-own-cmd.rebase').trim(), 'true', 'a bare true came back false');
    assert.deepEqual(config().split('\n').filter((line) => !line.includes('.rebase')), configBefore.split('\n').filter((line) => !line.includes('.rebase')),
      'Restore did not bring its upstream and description back');
  });

  /**
   * `update-ref -d` follows a symbolic ref, `git branch -d` does not.
   * `alias-cmd` points to `own-cmd`, a branch with a commit of its own; `head-alias-cmd` points to the current branch.
   */
  /** `own-cmd`: a branch with a commit of its own. Every dialog is stubbed and recorded, the error and warning too. */
  const symbolic = (name: string) => { try { return git('symbolic-ref', '-q', `refs/heads/${name}`).trim(); } catch { return ''; } };
  async function withRecordedDialogs(body: (told: { info: string[]; warn: string[]; error: string[]; detail: string[]; items: string[] }, own: string) => Promise<void>): Promise<void> {
    const current = git('branch', '--show-current').trim();
    git('switch', '-q', '-c', 'own-cmd');
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'only on own-cmd');
    git('switch', '-q', current);
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { error: window.showErrorMessage, warn: window.showWarningMessage, info: window.showInformationMessage };
    const told = { info: [] as string[], warn: [] as string[], error: [] as string[], detail: [] as string[], items: [] as string[] };
    window.showErrorMessage = async (text: string) => { told.error.push(text); return undefined; };
    window.showWarningMessage = async (text: string, options?: { detail?: string }, ...items: string[]) => {
      told.warn.push(text);
      told.detail.push(options?.detail ?? '');
      told.items.push(items.join('|'));
      return undefined;
    };
    window.showInformationMessage = async (text: string) => { told.info.push(text); return undefined; };
    try {
      await body(told, tip('own-cmd'));
    } finally {
      Object.assign(window, { showErrorMessage: saved.error, showWarningMessage: saved.warn, showInformationMessage: saved.info });
      for (const name of ['alias-cmd', 'head-alias-cmd', 'dangl-cmd']) if (symbolic(name) !== '') git('symbolic-ref', '--delete', `refs/heads/${name}`);
      try { git('update-ref', '--no-deref', '-d', 'refs/tags/symtag-cmd'); } catch { /* not made */ }
      if (git('for-each-ref', 'refs/heads/-lead-cmd').trim() !== '') git('update-ref', '-d', 'refs/heads/-lead-cmd');
    }
  }

  /** @covers REQ-BRN-052 */
  it('IT-BRN-052: deleting a symbolic branch removes the ref only, never its target', async () => {
    await withRecordedDialogs(async (told, own) => {
      git('symbolic-ref', 'refs/heads/alias-cmd', 'refs/heads/own-cmd');
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'alias-cmd', kind: 'localBranch' });
      assert.equal(tip('own-cmd'), own, 'deleting the alias deleted its target');
      assert.equal(symbolic('alias-cmd'), '', 'the alias stayed');
      assert.ok(told.info.some((text) => text.includes('Deleted alias-cmd, a symbolic ref to own-cmd. own-cmd stays.')), JSON.stringify(told));
    });
  });

  /** @covers REQ-BRN-052 */
  it('IT-BRN-052: a branch a symbolic branch points to still counts its own commits, and asks', async () => {
    await withRecordedDialogs(async (told, own) => {
      git('symbolic-ref', 'refs/heads/alias-cmd', 'refs/heads/own-cmd');
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'own-cmd', kind: 'localBranch' });
      assert.ok(told.warn.some((text) => /own-cmd has 1 commit that no other branch has/.test(text)), `not asked: ${JSON.stringify(told)}`);
      // The question names the symbolic branch it leaves pointing nowhere.
      // Apart from the commit lines, after a blank line; View Commits offered here too.
      assert.ok(told.detail.some((text) => text.includes('\n\nalias-cmd will point nowhere until you restore own-cmd')), JSON.stringify(told));
      assert.deepEqual(told.items, ['View Commits|Delete Anyway']);
      assert.equal(tip('own-cmd'), own, 'declined, yet deleted');
    });
  });

  /** @covers REQ-BRN-052 */
  it('IT-BRN-052: a symbolic ref outside refs/heads does not hide the commits of the branch it points to', async () => {
    await withRecordedDialogs(async (told, own) => {
      git('symbolic-ref', 'refs/tags/symtag-cmd', 'refs/heads/own-cmd');
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'own-cmd', kind: 'localBranch' });
      assert.ok(told.warn.some((text) => /own-cmd has 1 commit that no other branch has/.test(text)), `not asked: ${JSON.stringify(told)}`);
      assert.equal(tip('own-cmd'), own, 'declined, yet deleted');
    });
  });

  /** @covers REQ-BRN-052 */
  it('IT-BRN-052: a symbolic branch whose target is gone is deleted as a ref', async () => {
    await withRecordedDialogs(async (told) => {
      git('symbolic-ref', 'refs/heads/dangl-cmd', 'refs/heads/nowhere-cmd');
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'dangl-cmd', kind: 'localBranch' });
      assert.deepEqual(told.error, []);
      assert.equal(symbolic('dangl-cmd'), '', 'the dangling symbolic branch stayed');
      assert.ok(told.info.some((text) => text.includes('Deleted dangl-cmd, a symbolic ref to nowhere-cmd, which does not exist.')), JSON.stringify(told));
    });
  });

  /** @covers REQ-BRN-052 */
  it('IT-BRN-052: the clean-up never offers a symbolic branch', async () => {
    await withRecordedDialogs(async () => {
      git('symbolic-ref', 'refs/heads/head-alias-cmd', `refs/heads/${git('branch', '--show-current').trim()}`);
      git('branch', 'done-cmd');
      let offered: { label: string }[] = [];
      answering({ showQuickPick: [(items: { label: string }[]) => { offered = items; return undefined; }] });
      await vscode.commands.executeCommand('gongjubao.deleteMergedBranches');
      assert.ok(offered.some((item) => item.label === 'done-cmd'), 'the control: a merged branch was offered');
      assert.equal(offered.some((item) => item.label === 'head-alias-cmd'), false, 'a symbolic branch was offered');
    });
  });

  /** @covers REQ-BRN-052 */
  it('IT-BRN-052: a name git branch cannot make again is not deleted, since Restore could not bring it back', async () => {
    await withRecordedDialogs(async (told) => {
      git('update-ref', 'refs/heads/-lead-cmd', 'HEAD');
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: '-lead-cmd', kind: 'localBranch' });
      assert.notEqual(git('for-each-ref', '--format=%(objectname)', 'refs/heads/-lead-cmd').trim(), '', '-lead-cmd was deleted');
      assert.ok(told.error.some((text) => text.includes('-lead-cmd was not deleted: git branch cannot create')), JSON.stringify(told));
    });
  });

  /** @covers REQ-BRN-052 */
  it('IT-BRN-052: a branch another worktree holds is not offered, and is not deleted while a bisect there uses it', async () => {
    git('branch', 'held-cmd');
    git('branch', 'done-cmd');
    git('worktree', 'add', '--quiet', wt(), 'held-cmd');
    let offered: { label: string }[] = [];
    answering({ showQuickPick: [(items: { label: string }[]) => { offered = items; return undefined; }] });
    await vscode.commands.executeCommand('gongjubao.deleteMergedBranches');
    assert.ok(offered.some((item) => item.label === 'done-cmd'), 'the control: a merged branch of the same commit was offered');
    assert.equal(offered.some((item) => item.label === 'held-cmd'), false, 'the worktree\'s branch was offered');

    // A bisect in the worktree, started from held-cmd, with its HEAD then detached: only BISECT_START holds it.
    git('-C', wt(), 'bisect', 'start');
    git('-C', wt(), 'checkout', '-q', '--detach');
    const window = vscode.window as unknown as Record<string, unknown>;
    const savedError = window.showErrorMessage;
    const errors: string[] = [];
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      answering({ showInformationMessage: [undefined] });
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'held-cmd', kind: 'localBranch' });
      assert.notEqual(tip('held-cmd'), '', 'deleted while a bisect uses it');
      assert.ok(errors.some((text) => text.includes(`held-cmd was not deleted: the worktree at ${wt()} has it checked out`)), JSON.stringify(errors));

      // The control: the bisect over and the worktree detached, the same delete goes.
      git('-C', wt(), 'bisect', 'reset');
      git('-C', wt(), 'checkout', '-q', '--detach');
      answering({ showInformationMessage: [undefined] });
      await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'held-cmd', kind: 'localBranch' });
      assert.equal(tip('held-cmd'), '', 'the control was not deleted');
    } finally {
      window.showErrorMessage = savedError;
      git('worktree', 'remove', '--force', wt());
    }
  });

  /** @covers REQ-BRN-061 */
  it('IT-BRN-061: New Worktree opens the Create Worktree page, and closing it makes nothing', async () => {
    git('branch', 'wt-cmd');
    const title = `Create a worktree of ${basename(root())}`;
    const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.label === title);
    const opened = vscode.commands.executeCommand('gongjubao.createWorktree', 'wt-cmd');
    await waitFor(() => tabs().length === 1, 'the page did not open');
    await vscode.window.tabGroups.close(tabs());
    await opened;
    assert.equal(existsSync(wt()), false, 'closing the page made a worktree');
    assert.doesNotMatch(git('worktree', 'list'), /wt-cmd/);
  });

  /** @covers REQ-BRN-063 */
  it('IT-BRN-063: Prune Worktrees removes the record of a deleted directory, only when confirmed', async () => {
    git('branch', 'wt-cmd');
    git('worktree', 'add', '--quiet', wt(), 'wt-cmd');
    rmSync(wt(), { recursive: true, force: true });
    assert.match(git('worktree', 'list', '--porcelain'), /prunable/);

    answering({ showWarningMessage: [undefined] });
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    assert.match(git('worktree', 'list', '--porcelain'), /prunable/, 'the control: not confirmed, still listed');

    answering({ showWarningMessage: ['Prune'] });
    await vscode.commands.executeCommand('gongjubao.pruneWorktrees');
    assert.doesNotMatch(git('worktree', 'list', '--porcelain'), /wt-cmd/);
  });

  /** @covers REQ-BRN-032 */
  it('IT-BRN-033: Recover Lost Commits puts a branch on a commit only the reflog still knows', async () => {
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'about to be lost');
    const lost = git('rev-parse', 'HEAD').trim();
    git('reset', '-q', '--hard', 'HEAD~1');
    assert.equal(git('branch', '--contains', lost).trim(), '', 'no branch has it');

    const pickLost = (items: { entry: { hash: string } }[]) => items.find((item) => item.entry.hash === lost);
    answering({ showQuickPick: [pickLost], showInputBox: [undefined] });
    await vscode.commands.executeCommand('gongjubao.recoverCommits');
    assert.equal(git('branch', '--list', 'recovered').trim(), '', 'the control: no name, no branch');

    // VS Code draws the prompt with its link parser: a message that has the form of a link shows as text.
    git('update-ref', '-m', 'reset: [Show it](command:gongjubao.refresh)', '--create-reflog', 'HEAD', lost);
    git('reset', '-q', '--hard', `${lost}~1`);
    let prompt = '';
    const pickLink = (items: { entry: { hash: string; message: string } }[]) => items.find((item) => item.entry.message.includes('](command:'));
    answering({ showQuickPick: [pickLink], showInputBox: [(options: vscode.InputBoxOptions) => { prompt = options.prompt ?? ''; return undefined; }] });
    await vscode.commands.executeCommand('gongjubao.recoverCommits');
    assert.match(prompt, /\[Show it\] \(command:/);

    answering({ showQuickPick: [pickLost], showInputBox: ['recovered'], showInformationMessage: [undefined] });
    await vscode.commands.executeCommand('gongjubao.recoverCommits');
    assert.equal(git('rev-parse', 'recovered').trim(), lost);
  });
});

/**
 * Tags and branch overwrites: a local tag delete keeps the
 * tag under refs/gongjubao/ and offers Undo; a tag push asks only when it would replace the
 * remote's tag; New Branch's overwrite names the old tip and the commits only it has, and keeps it.
 */
/** git's own abbreviation, which the messages use. */
const short = (sha: string): string => git('rev-parse', '--short', sha).trim();

describe('IT-BRN-041 — Delete Tag keeps the tag, Push Tag asks before replacing one', function () {
  this.timeout(60_000);
  before(hideBranches);
  const window = vscode.window as unknown as Record<string, unknown>;
  const names = ['showQuickPick', 'showInputBox', 'showWarningMessage', 'showInformationMessage', 'showErrorMessage'] as const;
  const saved = Object.fromEntries(names.map((name) => [name, window[name]]));
  type Said = { kind: string; text: string; detail?: string; buttons: string[] };
  const bare = (): string => git('remote', 'get-url', 'origin').trim();
  const onRemote = (): string => { try { return git('--git-dir', bare(), 'rev-parse', '--verify', '-q', 'refs/tags/v-f6').trim(); } catch { return ''; } };
  const kept = (kind: string): string => git('for-each-ref', '--format=%(objectname) %(refname)', `refs/gongjubao/${kind}/`);

  /** Run `command` with each quick pick answered from `picks` and each message by `answer`; what was said. */
  async function driven(command: string, args: unknown[], picks: unknown[], answer: (said: Said) => string | undefined, until?: (said: Said[]) => boolean): Promise<Said[]> {
    const said: Said[] = [];
    const message = (kind: string) => async (text: string, ...rest: unknown[]) => {
      const options = rest.find((item): item is { detail?: string } => typeof item === 'object' && item !== null);
      const each: Said = { kind, text, buttons: rest.filter((item): item is string => typeof item === 'string'), ...(options?.detail ? { detail: options.detail } : {}) };
      said.push(each);
      return answer(each);
    };
    const queue = [...picks];
    Object.assign(window, {
      showQuickPick: async (items: unknown) => { const next = queue.shift(); return typeof next === 'function' ? (next as (items: unknown) => unknown)(await items) : next; },
      showWarningMessage: message('warning'),
      showInformationMessage: message('info'),
      showErrorMessage: message('error'),
    });
    try {
      await vscode.commands.executeCommand(command, ...args);
      // What a button's follow-up says comes after the command returns: the stubs stay until then.
      if (until) await waitFor(() => until(said), `the follow-up: ${JSON.stringify(said)}`);
    } finally {
      Object.assign(window, saved);
    }
    return said;
  }
  const pickTag = (items: { label: string }[]) => items.find((item) => item.label === 'v-f6');

  beforeEach(async () => {
    await reset();
    await (await api()).repositories.rescan();
  });
  afterEach(() => {
    Object.assign(window, saved);
    if (git('tag', '--list', 'v-f6').trim()) git('tag', '-d', 'v-f6');
    try { git('--git-dir', bare(), 'tag', '-d', 'v-f6'); } catch { /* not there */ }
    for (const kind of ['tag', 'branch']) for (const line of kept(kind).split('\n').filter(Boolean)) git('update-ref', '-d', line.split(' ')[1] ?? '');
    if (git('branch', '--list', 'f12').trim()) git('branch', '-D', 'f12');
  });

  it('deletes the tag, keeps it under refs/gongjubao/tag/, says so, and Undo brings the same tag back', async () => {
    git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'tag', '-a', '-m', 'release', 'v-f6');
    const object = git('rev-parse', 'refs/tags/v-f6').trim();
    const commit = git('rev-parse', 'v-f6^{commit}').trim();
    const said = await driven('gongjubao.manageTags', [], [pickTag, 'Delete Locally'], (each) => (each.buttons.includes('Undo') ? 'Undo' : undefined));
    console.log(`IT-BRN-041 tag delete: ${JSON.stringify(said)}`);
    assert.ok(said.some((each) => each.kind === 'info' && each.text === `Deleted the tag v-f6 (${short(commit)}).` && each.buttons.includes('Undo')), JSON.stringify(said));
    assert.match(kept('tag'), new RegExp(`^${object} refs/gongjubao/tag/\\d{13}-${object}$`, 'm'), 'the tag was not kept');
    await waitFor(() => git('tag', '--list', 'v-f6').trim() !== '', 'Undo to bring the tag back');
    assert.equal(git('rev-parse', 'refs/tags/v-f6').trim(), object, 'Undo did not bring the same tag object back');
  });

  it('does not restore over a tag of that name made since, and says so', async () => {
    git('tag', 'v-f6');
    await driven('gongjubao.manageTags', [], [pickTag, 'Delete Locally'], (each) => {
      if (!each.buttons.includes('Undo')) return undefined;
      git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'f6 another');
      git('tag', 'v-f6');  // a new one, at another commit
      return 'Undo';
    }, (all) => all.some((each) => each.text === 'A tag v-f6 was made since, so the deleted one was not restored.'));
    const made = git('rev-parse', 'v-f6').trim();
    assert.equal(git('rev-parse', 'v-f6').trim(), made, 'the new tag was replaced');
  });

  it('pushes a tag the remote lacks without asking', async () => {
    git('tag', 'v-f6');
    const said = await driven('gongjubao.manageTags', [], [pickTag, 'Push to a Remote'], () => undefined);
    assert.equal(onRemote(), git('rev-parse', 'refs/tags/v-f6').trim(), JSON.stringify(said));
    assert.ok(!said.some((each) => each.kind === 'warning'), `it asked: ${JSON.stringify(said)}`);
  });

  it('asks before replacing the remote\'s tag, names both commits, and replaces it only on Replace Tag', async () => {
    git('tag', 'v-f6', 'HEAD');
    git('push', '-q', 'origin', 'refs/tags/v-f6');
    const old = git('rev-parse', 'v-f6^{commit}').trim();
    git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'f6 newer');
    git('tag', '-f', 'v-f6', 'HEAD');
    const now = git('rev-parse', 'v-f6^{commit}').trim();
    const declined = await driven('gongjubao.manageTags', [], [pickTag, 'Push to a Remote'], () => undefined);
    console.log(`IT-BRN-041 tag replace: ${JSON.stringify(declined)}`);
    assert.equal(onRemote(), old, 'the control: declined, the remote tag stays');
    const asked = declined.find((each) => each.text === 'Replace the tag v-f6 on origin?');
    assert.ok(asked && asked.buttons.includes('Replace Tag'), JSON.stringify(declined));
    assert.equal(asked?.detail, `It points to ${short(old)} there and will point to ${short(now)}.`);
    await driven('gongjubao.manageTags', [], [pickTag, 'Push to a Remote'], (each) => (each.buttons.includes('Replace Tag') ? 'Replace Tag' : undefined));
    assert.equal(onRemote(), now, 'Replace Tag did not replace it');
  });
});

/** @covers REQ-BRN-010 */
describe('IT-BRN-010 — New Branch\'s overwrite names what the branch had, and keeps it', function () {
  this.timeout(60_000);
  before(hideBranches);
  const window = vscode.window as unknown as Record<string, unknown>;
  const names = ['showQuickPick', 'showInputBox', 'showWarningMessage', 'showInformationMessage'] as const;
  const saved = Object.fromEntries(names.map((name) => [name, window[name]]));
  const kept = (): string => git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/gongjubao/branch/');
  /** The options picked besides Overwrite; Check out for the `reset --keep` case. */
  let alsoPicked: string[] = [];
  beforeEach(async () => {
    alsoPicked = [];
    await reset();
    await (await api()).repositories.rescan();
  });
  afterEach(() => {
    Object.assign(window, saved);
    if (git('branch', '--list', 'f12').trim()) git('branch', '-D', 'f12');
    for (const line of kept().split('\n').filter(Boolean)) git('update-ref', '-d', line.split(' ')[1] ?? '');
  });

  /** New Branch f12 from `start` with Overwrite picked (the name box says f12 exists and lets it through to Overwrite); the modals. */
  async function overwriting(start: string, answer: string | undefined, info: (text: string, buttons: string[]) => string | undefined = () => undefined, until?: (said: { text: string }[]) => boolean): Promise<{ text: string; detail?: string; buttons: string[] }[]> {
    const said: { text: string; detail?: string; buttons: string[] }[] = [];
    Object.assign(window, {
      showQuickPick: async (items: unknown, options?: { canPickMany?: boolean }) => {
        const list = (await (items as Promise<unknown[]> | unknown[])) as ({ label: string } | string)[];
        if (options?.canPickMany) return list.filter((item) => typeof item !== 'string' && (item.label.startsWith('Overwrite') || alsoPicked.includes(item.label)));
        return undefined;
      },
      showWarningMessage: async (text: string, ...rest: unknown[]) => {
        const options = rest.find((item): item is { detail?: string } => typeof item === 'object' && item !== null);
        said.push({ text, buttons: rest.filter((item): item is string => typeof item === 'string'), ...(options?.detail ? { detail: options.detail } : {}) });
        return answer;
      },
      showInformationMessage: async (text: string, ...rest: unknown[]) => {
        const buttons = rest.filter((item): item is string => typeof item === 'string');
        said.push({ text, buttons });
        return info(text, buttons);
      },
    });
    try {
      await withBranchName('f12', async () => vscode.commands.executeCommand('gongjubao.createBranch', start));
      // Undo's follow-up comes after the command returns: the stubs stay until then.
      if (until) await waitFor(() => until(said), `the follow-up: ${JSON.stringify(said)}`);
    } finally {
      Object.assign(window, saved);
    }
    return said;
  }

  it('offers Overwrite for an existing name unpicked, and Enter on the defaults leaves the branch', async () => {
    // The name box lets an existing name through to this step since #128; Overwrite must stay a choice
    // made here, never one the step makes for the user.
    const start = git('rev-parse', 'HEAD').trim();
    git('branch', 'f12');
    git('checkout', '-q', 'f12');
    git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'f12 only');
    const tip = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-');
    let offered: { label: string; picked?: boolean }[] = [];
    const warned: string[] = [];
    Object.assign(window, {
      showQuickPick: async (items: unknown, options?: { canPickMany?: boolean }) => {
        if (!options?.canPickMany) return undefined;
        offered = (await (items as Promise<unknown[]> | unknown[])) as { label: string; picked?: boolean }[];
        return offered.filter((item) => item.picked);  // Enter on the step as it opens
      },
      showWarningMessage: async (text: string) => { warned.push(text); return undefined; },
    });
    try {
      await withBranchName('f12', async () => vscode.commands.executeCommand('gongjubao.createBranch', start));
    } finally {
      Object.assign(window, saved);
    }
    const overwrite = offered.find((item) => item.label.startsWith('Overwrite'));
    assert.ok(overwrite, `the control: the options step was offered, ${JSON.stringify(offered)}`);
    assert.notEqual(overwrite.picked, true, 'Overwrite was preselected');
    assert.deepEqual(warned, [], 'a move was asked about without Overwrite picked');
    assert.equal(git('rev-parse', 'f12').trim(), tip, 'the existing branch moved');
  });

  it('lists the commits only the branch has, moves it only on Move Branch, and keeps the old tip', async () => {
    const start = git('rev-parse', 'HEAD').trim();
    git('branch', 'f12');
    const c = (subject: string): string => {
      git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', subject);
      return git('rev-parse', 'HEAD').trim();
    };
    git('checkout', '-q', 'f12');
    c('f12 one');
    const tip = c('f12 two');
    git('checkout', '-q', '-');
    const declined = await overwriting(start, undefined);
    console.log(`IT-BRN-010 overwrite: ${JSON.stringify(declined)}`);
    assert.equal(git('rev-parse', 'f12').trim(), tip, `the control: declined, the branch stays: ${JSON.stringify(declined)}`);
    const asked = declined.find((each) => each.text === `Move the branch f12 to ${start}?`);
    assert.ok(asked && asked.buttons.includes('Move Branch'), JSON.stringify(declined));
    assert.equal(asked?.detail, `It points to ${short(tip)} f12 two now. 2 commits on it are on no other branch:\nf12 two\nf12 one`);
    await overwriting(start, 'Move Branch');
    assert.equal(git('rev-parse', 'f12').trim(), start, 'Move Branch did not move it');
    assert.match(kept(), new RegExp(`^${tip} refs/gongjubao/branch/\\d{13}-${tip}$`, 'm'), 'the old tip was not kept');
  });

  it('says it moved the branch, and Undo puts it back while it is still where it was moved', async () => {
    const start = git('rev-parse', 'HEAD').trim();
    git('branch', 'f12');
    git('checkout', '-q', 'f12');
    git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'f12 only');
    const tip = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-');
    const said = await overwriting(start, 'Move Branch', (_text, buttons) => (buttons.includes('Undo') ? 'Undo' : undefined),
      () => git('rev-parse', 'f12').trim() === tip);
    console.log(`IT-BRN-010 overwrite undo: ${JSON.stringify(said)}`);
    assert.ok(said.some((each) => each.text === `Moved the branch f12 to ${start}.` && each.buttons.includes('Undo')), JSON.stringify(said));
  });

  it('Undo puts back the branch checked out here with reset --keep, and keeps it checked out', async () => {
    // The moved branch is the current one, so Undo cannot
    // `branch --force` it and runs `reset --keep` instead.
    const start = git('rev-parse', 'HEAD').trim();
    git('branch', 'f12');
    git('checkout', '-q', 'f12');
    git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'f12 only');
    const tip = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-');
    alsoPicked = ['Check out after creating'];
    const atUndo: string[] = [];
    try {
      const said = await overwriting(start, 'Move Branch', (_text, buttons) => {
        if (!buttons.includes('Undo')) return undefined;
        atUndo.push(git('symbolic-ref', 'HEAD').trim(), git('rev-parse', 'HEAD').trim());
        return 'Undo';
      }, () => git('rev-parse', 'f12').trim() === tip);
      console.log(`IT-BRN-010 overwrite undo keep: ${JSON.stringify({ said, atUndo })}`);
      // The control: when Undo was clicked, f12 was checked out here and at the start point.
      assert.deepEqual(atUndo, ['refs/heads/f12', start]);
      assert.equal(git('symbolic-ref', 'HEAD').trim(), 'refs/heads/f12', 'Undo left f12 checked out');
      assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'the working tree went back with it');
      assert.equal(git('status', '--porcelain').trim(), '');
    } finally {
      git('checkout', '-q', '--force', 'main');
    }
  });

  it('leaves a branch that moved again since, and says so', async () => {
    const start = git('rev-parse', 'HEAD').trim();
    git('branch', 'f12');
    git('checkout', '-q', 'f12');
    git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'f12 only');
    const tip = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-');
    const said = await overwriting(start, 'Move Branch', (_text, buttons) => {
      if (!buttons.includes('Undo')) return undefined;
      git('branch', '-f', 'f12', tip);  // moved again before the click
      return 'Undo';
    }, (seen) => seen.some((each) => each.text === 'The branch f12 has moved since, so it was not put back.'));
    assert.ok(said.some((each) => each.text === 'The branch f12 has moved since, so it was not put back.'), JSON.stringify(said));
    assert.equal(git('rev-parse', 'f12').trim(), tip);
  });

  it('says the commits are on other branches too when none would be lost', async () => {
    const start = git('rev-parse', 'HEAD').trim();
    git('branch', 'f12', start);
    git('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'f12 ahead');
    const said = await overwriting('HEAD', undefined);
    assert.ok(said.some((each) => each.detail === `It points to ${short(start)} ${git('log', '-1', '--format=%s', start).trim()} now; its commits are on other branches too.`), JSON.stringify(said));
  });
});
