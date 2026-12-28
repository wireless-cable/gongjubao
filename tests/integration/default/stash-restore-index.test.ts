import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as vscode from 'vscode';
import { join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { api, reset, write, git, root, waitFor, hideBranches, hideChanges } from '../support/harness';

/**
 * Update Project, smart pull and smart checkout
 * set the working tree aside with `stash push` and put it back with `popStash`; a pop
 * without `--index` brings a staged change back unstaged (`M ` → ` M`). Shown here with Update
 * Project against a remote that cannot be reached: the update fails, the stash is popped, and the
 * staged change must still be staged.
 *
 * @covers REQ-SYN-011, REQ-SYN-022, REQ-BRN-022
 */
describe('IT-SYN-022 — what was staged before an update is staged after it', function () {
  this.timeout(60_000);
  let url = '';
  let tracking = '';
  let scratch = '';

  beforeEach(async () => {
    answers = {};
    await reset();
    await hideChanges();
    await hideBranches();
    url = git('remote', 'get-url', 'origin').trim();
    tracking = git('rev-parse', 'refs/remotes/origin/main').trim();
    scratch = mkdtempSync(join(tmpdir(), 'popkeep-'));
  });
  afterEach(async () => {
    git('remote', 'set-url', 'origin', url);
    git('update-ref', 'refs/remotes/origin/main', tracking);
    git('stash', 'clear');
    rmSync(scratch, { recursive: true, force: true });
    await reset();
  });

  /** What the warnings said and offered, in order. */
  let warnings: { text: string; items: unknown[] }[] = [];
  /** What each warning answers, by its first words; unanswered ones are dismissed. */
  let answers: Record<string, string> = {};

  /** `until`: what to wait for with the dialogs still answered (Drop Stash's modal comes after the update). */
  async function updateProject(until: () => Promise<void> = async () => undefined): Promise<void> {
    const { repositories } = await api();
    await repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    warnings = [];
    window.showWarningMessage = async (text: string, ...items: unknown[]) => {
      warnings.push({ text, items });
      const key = Object.keys(answers).find((start) => text.startsWith(start));
      return key === undefined ? undefined : answers[key];
    };
    window.showInformationMessage = async () => undefined;
    window.showErrorMessage = async () => undefined;
    try {
      await vscode.commands.executeCommand('gongjubao.updateProject');
      await until();
    } finally {
      Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
    }
  }

  it('sets nothing aside when the only entry is an ignored file (it is no change)', async () => {
    // `git status --ignored=matching` lists it; `stash push --include-untracked` has nothing to take, made no entry,
    // and the update stopped with "could not stash the working tree".
    writeFileSync(join(root(), '.git', 'info', 'exclude'), '\n/ignored-by-it-syn-022/\n', { flag: 'a' });
    write('ignored-by-it-syn-022/build.log', 'built\n');
    const { repositories } = await api();
    const seen: string[] = [];
    const watching = repositories.git.observe(({ args }) => { seen.push(args.filter((arg) => !arg.startsWith('-c') && !arg.includes('=')).join(' ')); });
    try {
      await updateProject();
    } finally {
      watching.dispose();
      rmSync(join(root(), 'ignored-by-it-syn-022'), { recursive: true, force: true });
    }
    assert.ok(seen.some((args) => /^(pull|fetch|merge|rebase)\b/.test(args)), `the control: the update ran: ${JSON.stringify(seen)}`);
    assert.ok(!seen.some((args) => args.startsWith('stash push')), `an ignored file was stashed: ${JSON.stringify(seen)}`);
    assert.deepEqual(warnings.map((each) => each.text), [], 'the update said something');
  });

  it('keeps a staged change staged and an unstaged one unstaged when the update fails', async () => {
    write('staged.txt', 'one\n');
    write('unstaged.txt', 'one\n');
    git('add', '--', 'staged.txt', 'unstaged.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two tracked files');
    write('staged.txt', 'one\ntwo\n');
    git('add', '--', 'staged.txt');
    write('unstaged.txt', 'one\ntwo\n');
    const before = git('status', '--porcelain=v1', '--untracked-files=no');
    assert.equal(before, 'M  staged.txt\n M unstaged.txt\n', 'the control: one staged, one not');
    git('remote', 'set-url', 'origin', join(root(), 'no-such-remote.git'));

    await updateProject();

    assert.equal(git('stash', 'list'), '', 'the entry was popped');
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=no'), before, 'the index and the working tree came back as they were');
  });

  const lines = (name: string, change: Record<number, string> = {}) =>
    Array.from({ length: 10 }, (_, i) => change[i + 1] ?? `${name} line ${i + 1}`).join('\n') + '\n';

  /**
   * `origin` a bare repository one commit ahead of `main`, made by `change` on top of a commit
   * holding a.txt; `main` and `origin/main` stay at that commit.
   */
  function upstreamAhead(change: () => void): void {
    const remote = join(scratch, 'up.git');
    git('init', '-q', '--bare', remote);
    write('a.txt', lines('a'));
    git('add', '--', 'a.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a.txt');
    const base = git('rev-parse', 'HEAD').trim();
    change();
    git('commit', '-q', '--no-gpg-sign', '-m', 'upstream');
    git('push', '-q', remote, 'HEAD:refs/heads/main');
    git('reset', '-q', '--hard', base);
    git('remote', 'set-url', 'origin', remote);
    git('update-ref', 'refs/remotes/origin/main', base);
  }

  /** Line 5 staged, then put back in the file, and line 1 changed there: only the index conflicts with an upstream line 5. */
  function stagedAgainstUpstream(): void {
    write('a.txt', lines('a', { 5: 'a line 5 staged' }));
    git('add', '--', 'a.txt');
    write('a.txt', lines('a', { 1: 'a line 1 mine' }));
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=no'), 'MM a.txt\n', 'the control: staged, and changed again');
  }

  it('says what is true when the update changed another line of the staged file', async () => {
    // Before git 2.98 the index's patch does not apply here; git 2.98 merges the index and restores the staging.
    upstreamAhead(() => {
      write('a.txt', lines('a', { 7: 'a line 7 UPSTREAM' }));
      git('add', '--', 'a.txt');
    });
    write('a.txt', lines('a', { 5: 'a line 5 staged' }));
    git('add', '--', 'a.txt');

    await updateProject();

    assert.equal(readFileSync(join(root(), 'a.txt'), 'utf8'), lines('a', { 5: 'a line 5 staged', 7: 'a line 7 UPSTREAM' }), 'the update arrived and the change came back');
    const status = git('status', '--porcelain=v1', '--untracked-files=no');
    const kept = git('stash', 'list', '--format=%H').trim().split('\n').filter(Boolean);
    if (status === 'M  a.txt\n') {
      assert.deepEqual(kept, [], 'the staging is back, so no entry is kept');
      assert.deepEqual(warnings.map((each) => each.text), [], 'and nothing says that it is not');
    } else {
      assert.equal(status, ' M a.txt\n', 'back, but unstaged');
      assert.equal(kept.length, 1, 'the entry is kept: it is the only record of what was staged');
      assert.ok(warnings.some((each) => each.text.startsWith('Restored your changes, but not which of them were staged')), JSON.stringify(warnings));
    }
  });

  it('where git cannot restore the staging, the changes come back unstaged and the entry is kept', async () => {
    // Upstream changes the staged line ("conflicts in index. Try without --index.").
    upstreamAhead(() => {
      write('a.txt', lines('a', { 5: 'a line 5 UPSTREAM' }));
      git('add', '--', 'a.txt');
    });
    stagedAgainstUpstream();

    await updateProject();

    assert.equal(readFileSync(join(root(), 'a.txt'), 'utf8'), lines('a', { 1: 'a line 1 mine', 5: 'a line 5 UPSTREAM' }), 'the update arrived and the change came back');
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=no'), ' M a.txt\n', 'back, but unstaged');
    const kept = git('stash', 'list', '--format=%H').trim().split('\n').filter(Boolean);
    assert.equal(kept.length, 1, 'the entry is kept: it is the only record of what was staged');
    assert.equal(git('diff', `${kept[0]}^1`, `${kept[0]}^2`, '--', 'a.txt').includes('+a line 5 staged'), true, 'and it still holds the staged change');
    const warning = warnings.find((each) => each.text.startsWith('Restored your changes'));
    assert.equal(warning?.text, `Restored your changes, but not which of them were staged: git could not restore the staging. The stash ${kept[0]?.slice(0, 12)} is kept; drop it when you have checked.`);
    assert.deepEqual(warning?.items, ['Show Stash', 'Drop Stash']);
  });

  it('an untracked file in the way is said as such, never as "run git stash apply" (the tracked changes are already back)', async () => {
    upstreamAhead(() => {
      write('n.txt', 'upstream n\n');
      git('add', '--', 'n.txt');
    });
    write('a.txt', lines('a', { 5: 'a line 5 staged' }));
    git('add', '--', 'a.txt');
    write('n.txt', 'untracked n\n');

    await updateProject();

    assert.equal(git('status', '--porcelain=v1', '--untracked-files=no'), 'M  a.txt\n', 'the tracked change is back, and staged');
    assert.equal(readFileSync(join(root(), 'n.txt'), 'utf8'), 'upstream n\n', 'the upstream file stays');
    const kept = git('stash', 'list', '--format=%H').trim().split('\n').filter(Boolean);
    assert.equal(kept.length, 1, 'the entry is kept, with the untracked file');
    assert.equal(warnings.some((each) => each.text.includes('git stash apply')), false, JSON.stringify(warnings));
    const warning = warnings.find((each) => each.text.startsWith('Restored your changes, except'));
    assert.equal(warning?.text, `Restored your changes, except the untracked files of the stash that already exist here: those were left as they are. The stash ${kept[0]?.slice(0, 12)} is kept with its copies of them; drop it when you have compared them.`);
    assert.deepEqual(warning?.items, ['Show Stash', 'Drop Stash']);
  });

  it('neither the staging nor an untracked file restored, both named', async () => {
    upstreamAhead(() => {
      write('a.txt', lines('a', { 5: 'a line 5 UPSTREAM' }));
      write('n.txt', 'upstream n\n');
      git('add', '--', 'a.txt', 'n.txt');
    });
    stagedAgainstUpstream();
    write('n.txt', 'untracked n\n');

    await updateProject();

    assert.equal(git('status', '--porcelain=v1', '--untracked-files=no'), ' M a.txt\n', 'the tracked change is back, unstaged');
    const kept = git('stash', 'list', '--format=%H').trim().split('\n').filter(Boolean);
    assert.equal(kept.length, 1, 'the entry is kept');
    assert.equal(warnings.some((each) => each.text.includes('git stash apply')), false, JSON.stringify(warnings));
    const warning = warnings.find((each) => each.text.includes('already exist here were left as they are'));
    assert.equal(warning?.text, `Restored your changes, but not which of them were staged: git could not restore the staging. The untracked files of the stash that already exist here were left as they are. The stash ${kept[0]?.slice(0, 12)} is kept with its copies of them; drop it when you have compared them.`);
  });

  it('Drop Stash asks, naming the entry by its subject and commit, and drops that entry', async () => {
    upstreamAhead(() => {
      write('a.txt', lines('a', { 5: 'a line 5 UPSTREAM' }));
      git('add', '--', 'a.txt');
    });
    stagedAgainstUpstream();
    answers = { 'Restored your changes': 'Drop Stash', 'Drop Stash ': 'Drop Stash' };

    await updateProject(() => waitFor(async () => git('stash', 'list') === '', 'the kept entry to be dropped'));

    const modal = warnings.find((each) => each.text.startsWith('Drop Stash '));
    // §9.2's confirmation, by its commit and subject, never by position.
    assert.match(modal?.text ?? '', /^Drop Stash [0-9a-f]{12}\?$/, JSON.stringify(warnings));
    assert.match(JSON.stringify(modal?.items), /^\[\{"modal":true,"detail":"\\"gongjubao: update workspace [^"\\]*\\"\. Its changes are kept nowhere else\."\},"Drop Stash"\]$/, JSON.stringify(modal?.items));
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=no'), ' M a.txt\n', 'dropping the entry changed no file');
  });

  describe('a pull that stops on a conflict puts nothing back in the middle of it (REQ-SYN-011, REQ-SYN-022)', () => {
    let said: string[] = [];
    const RESTORE = 'then Copy Restore Command gives the command that restores them. If a file of the stash exists here by then, move it away first.';

    beforeEach(() => git('config', 'pull.rebase', 'false'));
    afterEach(() => {
      if (existsSync(join(root(), '.git', 'rebase-merge'))) git('rebase', '--abort');
      git('config', '--unset', 'pull.rebase');
    });

    /** Upstream and a local commit both change line 5 of a.txt; upstream changes f.txt, which has a local change too. */
    function diverged(theirs = 'upstream\n'): void {
      write('f.txt', 'base\n');
      git('add', '--', 'f.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'f.txt');
      upstreamAhead(() => {
        write('a.txt', lines('a', { 5: 'a line 5 UPSTREAM' }));
        write('f.txt', theirs);
        git('add', '--', 'a.txt', 'f.txt');
      });
      write('a.txt', lines('a', { 5: 'a line 5 LOCAL' }));
      git('commit', '-q', '--no-gpg-sign', '-am', 'local');
      write('f.txt', 'MY WORK\n');
    }

    /**
     * Run `command` with every message recorded, the first of `buttons` chosen when offered, and the pull options `ids`
     * ticked. `during` runs as the last of `buttons` is chosen.
     */
    async function run(command: string, { args = [] as unknown[], buttons = ['Smart Pull'], ids = [] as string[], during = () => {} } = {}): Promise<void> {
      await (await api()).repositories.rescan();
      const window = vscode.window as unknown as Record<string, unknown>;
      const names = ['showInputBox', 'showQuickPick', 'showWarningMessage', 'showInformationMessage', 'showErrorMessage'];
      const saved = Object.fromEntries(names.map((name) => [name, window[name]]));
      said = [];
      const record = async (text: string, ...rest: unknown[]) => {
        said.push(`${text} ${JSON.stringify(rest)}`);
        const picked = rest.find((item) => typeof item === 'string' && buttons.includes(item));
        if (picked !== undefined && picked === buttons.at(-1)) during();
        return picked;
      };
      Object.assign(window, { showInputBox: async () => 'main', showQuickPick: async (items: { id?: string }[]) => (await items).filter((item) => ids.includes(item.id ?? '')), showWarningMessage: record, showInformationMessage: record, showErrorMessage: record });
      try {
        await vscode.commands.executeCommand(command, ...args);
      } finally {
        Object.assign(window, saved);
      }
    }

    /** The one entry, which holds the local change; its short commit. */
    function keptEntry(): string {
      const kept = git('stash', 'list', '--format=%H').trim().split('\n').filter(Boolean);
      assert.equal(kept.length, 1, `the entry is kept: ${JSON.stringify(said)}`);
      assert.equal(git('show', `${kept[0]}:f.txt`), 'MY WORK\n', 'and holds the local change');
      return (kept[0] as string).slice(0, 12);
    }

    it('Smart Pull says where the changes are, and not that they conflict', async () => {
      diverged();
      await run('gongjubao.pull');
      const short = keptEntry();
      assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'a.txt', `the control: the pull stopped on its conflict ${JSON.stringify(said)}`);
      assert.ok(said.some((text) => text.startsWith(`Your changes were set aside before the pull, which stopped before its end: they are in the stash ${short}. Commit or abort the merge first; ${RESTORE}`)), JSON.stringify(said));
      assert.ok(!said.some((text) => text.includes('Uncommitted changes that were saved before')), JSON.stringify(said));
    });

    it('Smart Pull puts nothing into a merge that stopped with no conflict left', async () => {
      diverged();
      // Keeps git's merge open with everything staged: the pop would add the local change to the merge commit.
      const hook = join(root(), '.git', 'hooks', 'pre-merge-commit');
      mkdirSync(join(root(), '.git', 'hooks'), { recursive: true });
      writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      git('config', 'merge.ours.driver', 'true');
      writeFileSync(join(root(), '.git', 'info', 'attributes'), 'a.txt merge=ours\n');
      try {
        await run('gongjubao.pull');
      } finally {
        rmSync(hook, { force: true });
        rmSync(join(root(), '.git', 'info', 'attributes'), { force: true });
        git('config', '--unset', 'merge.ours.driver');
      }
      assert.ok(existsSync(join(root(), '.git', 'MERGE_HEAD')), `the control: the merge is open ${JSON.stringify(said)}`);
      const short = keptEntry();
      assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'upstream\n', 'the merge was left as git made it');
      assert.ok(said.some((text) => text.startsWith('Your changes were set aside before the pull') && text.includes(short)), JSON.stringify(said));
    });

    it('Update Project says that the update failed and where the changes are', async () => {
      diverged();
      await run('gongjubao.updateProject');
      const short = keptEntry();
      assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'a.txt', `the control: the update stopped on its conflict ${JSON.stringify(said)}`);
      assert.ok(said.some((text) => text.includes('Update Failed') && text.includes(`your changes are in ${short} and`)), JSON.stringify(said));
      assert.ok(said.some((text) => text.startsWith('Your changes were set aside before') && text.includes(short)), JSON.stringify(said));
    });

    it('Update Project that stops in a rebase keeps the entry for the end of that rebase', async () => {
      diverged();
      git('config', 'pull.rebase', 'true');
      await run('gongjubao.updateProject');
      const short = keptEntry();
      assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), `the control: the rebase is open ${JSON.stringify(said)}`);
      assert.ok(said.some((text) => text.includes('Update Failed') && !text.includes('up to date')), JSON.stringify(said));
      assert.ok(said.some((text) => text.includes(`they are in the stash ${short}. They are put back when Continue finishes the rebase or Abort undoes it`)), JSON.stringify(said));
    });

    it('a squash that stops on a conflict pops nothing, and says where the changes are', async () => {
      diverged();
      const { repositories } = await api();
      const seen: string[] = [];
      const watching = repositories.git.observe(({ args }) => { seen.push(args.join(' ')); });
      try {
        await run('gongjubao.pull', { ids: ['squash'] });
      } finally {
        watching.dispose();
      }
      assert.ok(!existsSync(join(root(), '.git', 'MERGE_HEAD')), 'the control: no operation is open');
      assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'a.txt', `the control: the squash left a conflict ${JSON.stringify(said)}`);
      const short = keptEntry();
      assert.ok(seen.some((args) => args.includes('stash push')) && !seen.some((args) => args.includes('stash pop')), JSON.stringify(seen));
      assert.ok(said.some((text) => text.startsWith(`Your changes were set aside before the pull, which stopped before its end: they are in the stash ${short}. Commit or discard the squashed changes first; ${RESTORE}`)), JSON.stringify(said));
    });

    /** Update Project stopped in its rebase, with a local change to f.txt that fits whichever way it ends. */
    async function stoppedUpdate(): Promise<void> {
      diverged('upstream elsewhere\n');
      git('config', 'pull.rebase', 'true');
      git('reset', '-q', '--hard', 'HEAD');
      write('g.txt', 'base\n');
      git('add', '--', 'g.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'g.txt');
      write('g.txt', 'MY WORK\n');
      git('add', '--', 'g.txt');
      await run('gongjubao.updateProject');
      assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), `the control: the rebase is open ${JSON.stringify(said)}`);
      assert.notEqual(git('stash', 'list'), '', 'the control: the changes are in the entry');
    }

    /** The staged change to g.txt is back, once, and nothing else is changed or left. */
    async function backOnce(): Promise<void> {
      await waitFor(() => git('stash', 'list') === '', 'the entry to go');
      assert.ok(!existsSync(join(root(), '.git', 'rebase-merge')), `the rebase ended ${JSON.stringify(said)}`);
      assert.equal(git('status', '--porcelain=v1'), 'M  g.txt\n', JSON.stringify(said));
      assert.equal(readFileSync(join(root(), 'g.txt'), 'utf8'), 'MY WORK\n');
      assert.equal(git('show', 'HEAD:g.txt'), 'base\n', 'in no commit');
      assert.equal(git('branch', '--show-current').trim(), 'main');
    }

    it('Continue puts the changes back when it ends the rebase the update stopped in', async () => {
      await stoppedUpdate();
      write('a.txt', lines('a', { 5: 'a line 5 RESOLVED' }));
      git('add', '--', 'a.txt');
      await run('gongjubao.continueOperation', { args: [root()] });
      await backOnce();
      assert.equal(git('show', 'HEAD~1:a.txt'), lines('a', { 5: 'a line 5 RESOLVED' }), 'the resolution is in the commit');
    });

    it('Abort puts the changes back when it undoes the rebase the update stopped in', async () => {
      await stoppedUpdate();
      await run('gongjubao.abortOperation', { args: [root()], buttons: ['Abort Rebase'] });
      await backOnce();
      assert.equal(git('show', 'HEAD~1:a.txt'), lines('a', { 5: 'a line 5 LOCAL' }), 'the branch is where it was');
    });

    /** Upstream and a local commit change different files, so a merge of the two has no conflict; f.txt is changed here too. */
    function apart(): void {
      diverged();
      git('reset', '-q', '--hard', 'HEAD~1');
      write('g.txt', 'local\n');
      git('add', '--', 'g.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'g.txt');
      write('f.txt', 'MY WORK\n');
    }

    /** The merge is open with what upstream brought, and the local change is in the one entry that the message names. */
    function mergeLeftOpen(operation: string): void {
      const short = keptEntry();
      assert.ok(existsSync(join(root(), '.git', 'MERGE_HEAD')), `the control: the merge is open ${JSON.stringify(said)}`);
      assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'upstream\n', 'as the merge made it');
      assert.ok(said.some((text) => text.startsWith(`Your changes were set aside before ${operation}, which left its merge uncommitted: they are in the stash ${short}. Commit or abort the merge first; ${RESTORE}`)), JSON.stringify(said));
    }

    it('Smart Pull with --no-commit puts nothing into the merge it leaves open', async () => {
      apart();
      await run('gongjubao.pull', { ids: ['noCommit'] });
      mergeLeftOpen('the pull');
    });

    it('Force Pull with --no-commit says to end the merge before the changes are restored', async () => {
      apart();
      await run('gongjubao.pull', { buttons: ['Force Pull', 'Discard and Pull'], ids: ['noCommit'] });
      mergeLeftOpen('the pull');
      assert.ok(!said.some((text) => text.includes('brings them back')), JSON.stringify(said));
    });

    /**
     * Force Pull with `files` untracked here and added upstream, its interactive rebase stopped at an `edit`, where git
     * exits 0. The new entry, which holds them, and what was said.
     */
    async function stoppedForce(files: readonly string[], buttons: string[] = []): Promise<{ entry: string; pulled: string[] }> {
      upstreamAhead(() => {
        for (const file of files) write(file, `upstream ${file}\n`);
        git('add', '--', ...files);
      });
      write('g.txt', 'local\n');
      git('add', '--', 'g.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'g.txt');
      for (const file of files) write(file, `mine ${file}\n`);
      git('config', 'pull.rebase', 'interactive');
      git('config', 'sequence.editor', 'sed -i s/^pick/edit/');
      try {
        await run('gongjubao.pull', { buttons: ['Force Pull', 'Discard and Pull', ...buttons] });
      } finally {
        git('config', '--unset', 'sequence.editor');
      }
      assert.ok(rebaseOpen(), `the control: the rebase is open ${JSON.stringify(said)}`);
      assert.ok(!said.some((text) => text.startsWith('Could not pull')), `the control: git exited 0 ${JSON.stringify(said)}`);
      const entry = git('rev-parse', 'refs/stash').trim();
      for (const file of files) assert.equal(git('show', `${entry}^3:${file}`), `mine ${file}\n`, 'the control: the entry holds the discarded file');
      return { entry, pulled: said };
    }
    const rebaseOpen = (): boolean => existsSync(join(root(), '.git', 'rebase-merge'));
    const entries = (): string[] => git('stash', 'list', '--format=%H').trim().split('\n').filter(Boolean);

    /** The stop names the entry and what to do first, and promises no put-back. */
    function saidDiscarded(pulled: string[], entry: string): void {
      const text = `Your changes were set aside before the pull, which stopped before its end: they are in the stash ${entry.slice(0, 12)}. Finish or abort the rebase first; ${RESTORE}`;
      assert.ok(pulled.includes(`${text} ["Show Stash","Copy Restore Command"]`), JSON.stringify(pulled));
      assert.ok(!pulled.some((each) => each.includes('They are put back') || each.startsWith('Pulled')), JSON.stringify(pulled));
    }

    it('Force Pull never puts the discarded changes back when its rebase stops at an edit and Continue ends it', async () => {
      const { entry, pulled } = await stoppedForce(['n.txt']);
      // Upstream's file gone, so that a put-back would succeed and show.
      git('rm', '-q', '--', 'n.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'no n.txt');
      await run('gongjubao.continueOperation', { args: [root()] });
      await waitFor(() => !rebaseOpen(), 'the rebase to end');
      assert.deepEqual(entries(), [entry], `the entry is kept ${JSON.stringify(said)}`);
      assert.ok(!existsSync(join(root(), 'n.txt')), `the discarded file is not put back ${JSON.stringify(said)}`);
      saidDiscarded(pulled, entry);
    });

    it('Force Pull never puts the discarded changes back when Abort undoes its rebase, and leaves an older entry alone', async () => {
      write('older.txt', 'older work\n');
      git('stash', 'push', '--include-untracked', '-q', '-m', 'the user\'s older entry', '--', 'older.txt');
      const older = git('rev-parse', 'refs/stash').trim();
      const { entry, pulled } = await stoppedForce(['n.txt']);
      const before = git('rev-parse', 'refs/heads/main').trim();
      await run('gongjubao.abortOperation', { args: [root()], buttons: ['Abort Rebase'] });
      await waitFor(() => !rebaseOpen(), 'the rebase to end');
      assert.deepEqual(entries(), [entry, older], `both entries are kept ${JSON.stringify(said)}`);
      assert.equal(git('status', '--porcelain=v1'), '', `the discarded file is not put back ${JSON.stringify(said)}`);
      assert.equal(git('rev-parse', 'HEAD').trim(), before, 'the control: the branch is where it was');
      assert.ok(![...pulled, ...said].some((text) => text.includes(older.slice(0, 12))), 'the older entry is not named');
      saidDiscarded(pulled, entry);
    });

    /** Run the command that Copy Restore Command gave, as the user pastes it: from another folder. */
    function paste(command: string): { status: number; stderr: string } {
      try {
        execFileSync('/bin/sh', ['-c', command], { cwd: tmpdir(), encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
        return { status: 0, stderr: '' };
      } catch (error) {
        return error as { status: number; stderr: string };
      }
    }

    for (const [end, command, button] of [['Abort', 'gongjubao.abortOperation', 'Abort Rebase'], ['Continue', 'gongjubao.continueOperation', '']] as const) {
      it(`Copy Restore Command of a stopped Force Pull brings the discarded files back after ${end}`, async () => {
        const files = ['-a \'q" file.txt', 'n.txt'];
        const read = (): string[] => files.map((file) => readFileSync(join(root(), file), 'utf8'));
        await vscode.env.clipboard.writeText('');
        const { entry } = await stoppedForce(files, ['Copy Restore Command']);
        await waitFor(async () => (await vscode.env.clipboard.readText()) !== '', 'the command on the clipboard');
        const restore = await vscode.env.clipboard.readText();
        await run(command, { args: [root()], buttons: [button] });
        await waitFor(() => !rebaseOpen(), 'the rebase to end');
        if (end === 'Continue') {
          // Upstream's files are here: git refuses, and nothing is lost.
          const refused = paste(restore);
          assert.notEqual(refused.status, 0);
          assert.match(refused.stderr, /already exists, no checkout/);
          assert.deepEqual(read(), files.map((file) => `upstream ${file}\n`), 'upstream\'s files stay');
          assert.deepEqual(entries(), [entry], 'the entry stays');
          for (const file of files) rmSync(join(root(), file));
        }
        assert.ok(files.every((file) => !existsSync(join(root(), file))), 'the control: not back before the command');
        assert.deepEqual(paste(restore), { status: 0, stderr: '' });
        assert.deepEqual(read(), files.map((file) => `mine ${file}\n`));
        assert.deepEqual(entries(), [entry], 'an apply keeps the entry');
      });
    }

    /** Upstream and a local commit both change line 5 of a.txt; upstream adds n.txt, which is untracked here. */
    function conflictPastUntracked(): void {
      upstreamAhead(() => {
        write('a.txt', lines('a', { 5: 'a line 5 UPSTREAM' }));
        write('n.txt', 'upstream n\n');
        git('add', '--', 'a.txt', 'n.txt');
      });
      write('a.txt', lines('a', { 5: 'a line 5 LOCAL' }));
      git('commit', '-q', '--no-gpg-sign', '-am', 'local');
      write('n.txt', 'mine\n');
    }

    /** The one entry, which holds the discarded n.txt. */
    function discardedEntry(): string {
      assert.equal(entries().length, 1, `the entry is kept: ${JSON.stringify(said)}`);
      assert.equal(git('show', `${entries()[0]}^3:n.txt`), 'mine\n', 'and holds the discarded file');
      return entries()[0] as string;
    }

    for (const [kind, rebase, first] of [['merge', 'false', 'Commit or abort the merge first'], ['rebase', 'true', 'Finish or abort the rebase first']] as const) {
      for (const end of ['Continue', 'Abort'] as const) {
        it(`Force Pull whose ${kind} stops on a conflict names the entry, and ${end} puts nothing back`, async () => {
          conflictPastUntracked();
          git('config', 'pull.rebase', rebase);
          const start = git('rev-parse', 'HEAD').trim();
          const open = (): boolean => existsSync(join(root(), '.git', kind === 'merge' ? 'MERGE_HEAD' : 'rebase-merge'));
          await run('gongjubao.pull', { buttons: ['Force Pull', 'Discard and Pull'] });
          assert.ok(open(), `the control: the ${kind} is open ${JSON.stringify(said)}`);
          assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'a.txt', 'the control: on its conflict');
          const entry = discardedEntry();
          const naming = said.filter((text) => text.includes(entry.slice(0, 12)));
          assert.equal(naming.length, 1, `the entry is named one time ${JSON.stringify(said)}`);
          assert.ok(naming[0]?.startsWith(`Your changes were set aside before the pull, which stopped before its end: they are in the stash ${entry.slice(0, 12)}. ${first}; ${RESTORE}`), naming[0]);
          assert.deepEqual(said.slice(2).map((text) => text.startsWith('Could not pull: ')), [true, false], `the reason one time, then the entry ${JSON.stringify(said)}`);

          if (end === 'Continue') {
            write('a.txt', lines('a', { 5: 'a line 5 RESOLVED' }));
            git('add', '--', 'a.txt');
            // Upstream's file gone, so that a put-back would succeed and show.
            git('rm', '-q', '-f', '--', 'n.txt');
          }
          await run(end === 'Continue' ? 'gongjubao.continueOperation' : 'gongjubao.abortOperation', { args: [root()], buttons: [`Abort ${kind === 'merge' ? 'Merge' : 'Rebase'}`] });
          await waitFor(() => !open(), `the ${kind} to end`);
          assert.equal(git('rev-parse', 'HEAD').trim() === start, end === 'Abort', `the control: ${JSON.stringify(said)}`);
          assert.equal(discardedEntry(), entry);
          assert.equal(git('status', '--porcelain=v1'), '', `nothing is put back ${JSON.stringify(said)}`);
        });
      }
    }

    it('Force Pull whose squash stops on a conflict names the entry', async () => {
      conflictPastUntracked();
      await run('gongjubao.pull', { buttons: ['Force Pull', 'Discard and Pull'], ids: ['squash'] });
      const short = discardedEntry().slice(0, 12);
      assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'a.txt', `the control: a conflict ${JSON.stringify(said)}`);
      assert.ok(said.some((text) => text.startsWith(`Your changes were set aside before the pull, which stopped before its end: they are in the stash ${short}. Commit or discard the squashed changes first; ${RESTORE}`)), JSON.stringify(said));
    });

    it('Force Pull that fails with nothing open names the entry in one message, and its command brings everything back', async () => {
      for (const name of ['f.txt', 'x.txt']) write(name, 'base\n');
      git('add', '--', 'f.txt', 'x.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'f and x');
      upstreamAhead(() => {
        write('f.txt', 'upstream\n');
        write('n.txt', 'upstream n\n');
        git('add', '--', 'f.txt', 'n.txt');
      });
      write('f.txt', 'staged\n');
      write('x.txt', 'not in the way\n');
      git('add', '--', 'f.txt');
      write('f.txt', 'staged\nand unstaged\n');
      write('n.txt', 'mine\n');
      const start = git('rev-parse', 'HEAD').trim();
      const before = git('status', '--porcelain=v1');
      assert.equal(before, 'MM f.txt\n M x.txt\n?? n.txt\n', 'the control: staged, changed again, untracked');
      await vscode.env.clipboard.writeText('');
      // The remote goes away between the refusal and the second pull.
      await run('gongjubao.pull', { buttons: ['Force Pull', 'Copy Restore Command', 'Discard and Pull'], during: () => rmSync(join(scratch, 'up.git'), { recursive: true }) });
      const entry = discardedEntry();
      const after = said.slice(2);
      assert.equal(after.length, 1, `one message ${JSON.stringify(said)}`);
      assert.match(after[0] ?? '', /^Could not pull: .+\. The changes set aside are in the stash [0-9a-f]{12}\. \["Show Stash","Copy Restore Command"\]$/);
      assert.ok(after[0]?.includes(entry.slice(0, 12)), after[0]);
      assert.equal(git('rev-parse', 'HEAD').trim(), start);
      assert.equal(git('status', '--porcelain=v1'), ' M x.txt\n', 'nothing is put back');
      await waitFor(async () => (await vscode.env.clipboard.readText()) !== '', 'the command on the clipboard');
      assert.deepEqual(paste(await vscode.env.clipboard.readText()), { status: 0, stderr: '' });
      assert.equal(git('status', '--porcelain=v1'), before, 'every file back, the staging too');
      assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'staged\nand unstaged\n');
      assert.equal(git('show', ':f.txt'), 'staged\n');
      assert.equal(readFileSync(join(root(), 'n.txt'), 'utf8'), 'mine\n');
    });

    /** Upstream adds n.txt, untracked here; a local commit, so a pull makes a merge commit; `body` is its hook. */
    async function forceWithHook(body: string, during?: () => void): Promise<string> {
      upstreamAhead(() => {
        write('n.txt', 'upstream n\n');
        git('add', '--', 'n.txt');
      });
      write('g.txt', 'local\n');
      git('add', '--', 'g.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'g.txt');
      write('n.txt', 'mine\n');
      const hook = join(root(), '.git', 'hooks', 'pre-merge-commit');
      mkdirSync(join(root(), '.git', 'hooks'), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      const window = vscode.window as unknown as Record<string, unknown>;
      const saved = window.withProgress;
      try {
        await run('gongjubao.pull', { buttons: ['Force Pull', 'Discard and Pull'], ...(during ? { during } : {}) });
      } finally {
        window.withProgress = saved;
        rmSync(hook, { force: true });
      }
      return discardedEntry();
    }

    it('Force Pull whose merge commit a hook refuses says the reason, then names the entry; Abort puts nothing back', async () => {
      const entry = await forceWithHook('exit 1');
      assert.ok(existsSync(join(root(), '.git', 'MERGE_HEAD')), `the control: the merge is open ${JSON.stringify(said)}`);
      assert.equal(said.length, 4, JSON.stringify(said));
      assert.ok(said[2]?.startsWith('Could not pull: '), said[2]);
      assert.equal(said[3], `Your changes were set aside before the pull, which stopped before its end: they are in the stash ${entry.slice(0, 12)}. Commit or abort the merge first; ${RESTORE} ["Show Stash","Copy Restore Command"]`);
      await run('gongjubao.abortOperation', { args: [root()], buttons: ['Abort Merge'] });
      await waitFor(() => !existsSync(join(root(), '.git', 'MERGE_HEAD')), 'the merge to end');
      assert.equal(discardedEntry(), entry);
      assert.equal(git('status', '--porcelain=v1'), '', 'nothing is put back');
    });

    it('Force Pull cancelled in the hook of its merge commit says that files are left staged', async () => {
      const reached = join(scratch, 'reached');
      try {
        const entry = await forceWithHook(`touch '${reached}'; exec sleep 60`, () => {
          // Cancel, as the user's click, while the hook runs.
          (vscode.window as unknown as Record<string, unknown>).withProgress = async (_options: unknown, task: (progress: unknown, token: unknown) => Promise<unknown>) => {
            const token = new vscode.CancellationTokenSource();
            const pulling = task({ report: () => {} }, token.token);
            await waitFor(() => existsSync(reached), 'the hook to run');
            token.cancel();
            return pulling;
          };
        });
        assert.ok(!existsSync(join(root(), '.git', 'MERGE_HEAD')), 'the control: git leaves no merge open');
        assert.equal(git('status', '--porcelain=v1'), 'A  n.txt\n', 'the control: and its result staged');
        assert.deepEqual(said.slice(2), [`The pull was cancelled. The changes set aside are in the stash ${entry.slice(0, 12)}. The pull left files staged: check them before you commit or restore the changes. ["Show Stash","Copy Restore Command"]`]);
      } finally {
        // A git stopped here can leave it, and each later command that writes the ref would fail.
        rmSync(join(root(), '.git', 'ORIG_HEAD.lock'), { force: true });
      }
    });

    it('Force Pull that is cancelled names the entry, and says nothing of a file that was staged before', async () => {
      write('x.txt', 'base\n');
      git('add', '--', 'x.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'x');
      upstreamAhead(() => {
        write('n.txt', 'upstream n\n');
        git('add', '--', 'n.txt');
      });
      write('n.txt', 'mine\n');
      write('x.txt', 'staged\n');
      git('add', '--', 'x.txt');
      const window = vscode.window as unknown as Record<string, unknown>;
      const saved = window.withProgress;
      const cancelled = { isCancellationRequested: true, onCancellationRequested: (listener: () => void) => { listener(); return { dispose: () => {} }; } };
      try {
        await run('gongjubao.pull', { buttons: ['Force Pull', 'Discard and Pull'], during: () => {
          window.withProgress = async (_options: unknown, task: (progress: unknown, token: unknown) => Promise<unknown>) => task({ report: () => {} }, cancelled);
        } });
      } finally {
        window.withProgress = saved;
      }
      const short = discardedEntry().slice(0, 12);
      assert.deepEqual(said.slice(2), [`The pull was cancelled. The changes set aside are in the stash ${short}. ["Show Stash","Copy Restore Command"]`]);
      assert.equal(git('status', '--porcelain=v1'), 'M  x.txt\n', 'nothing is put back');
    });

    it('Update Project puts nothing into the merge that branch.<name>.mergeOptions leaves open', async () => {
      apart();
      git('config', 'branch.main.mergeOptions', '--no-commit');
      try {
        await run('gongjubao.updateProject');
      } finally {
        git('config', '--unset', 'branch.main.mergeOptions');
      }
      mergeLeftOpen('the update');
      assert.ok(said.some((text) => text.includes(`the merge is not committed — your changes are in ${keptEntry()} and`)), JSON.stringify(said));
    });

    /** The user's own rebase, stopped on a.txt, with the resolution staged; upstream changes a.txt too. */
    function ownRebase(): string {
      diverged();
      return openOwnRebase();
    }

    function openOwnRebase(): string {
      git('reset', '-q', '--hard', 'HEAD');
      git('checkout', '-q', '--detach', 'HEAD~1');
      write('a.txt', lines('a', { 5: 'a line 5 ONTO' }));
      git('commit', '-q', '--no-gpg-sign', '-am', 'onto');
      const onto = git('rev-parse', 'HEAD').trim();
      git('checkout', '-q', 'main');
      assert.throws(() => git('rebase', onto), 'the control: the rebase stops');
      write('a.txt', lines('a', { 5: 'a line 5 RESOLVED' }));
      git('add', '--', 'a.txt');
      assert.equal(git('status', '--porcelain=v1'), 'M  a.txt\n', 'the control: the resolution is staged');
      return git('ls-files', '--stage');
    }

    /** The resolution is where it was, the rebase too, and no entry was made. */
    function untouched(index: string): void {
      assert.equal(git('ls-files', '--stage'), index, `the index changed: ${JSON.stringify(said)}`);
      assert.equal(readFileSync(join(root(), 'a.txt'), 'utf8'), lines('a', { 5: 'a line 5 RESOLVED' }));
      assert.equal(git('stash', 'list'), '', JSON.stringify(said));
      assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), 'the rebase is still open');
    }

    it('Update Project leaves a repository alone in which the user has a rebase open', async () => {
      const index = ownRebase();
      await run('gongjubao.updateProject');
      untouched(index);
      assert.ok(said.some((text) => text.includes('skipped: a rebase is in progress')), JSON.stringify(said));
    });

    for (const button of ['Smart Pull', 'Force Pull']) {
      it(`${button} is refused while the user has a rebase open, and nothing is set aside`, async () => {
        const index = ownRebase();
        await run('gongjubao.pull', { buttons: [button, 'Discard and Pull'] });
        untouched(index);
        assert.ok(said.some((text) => text.startsWith('Could not pull: a rebase is in progress, and local changes are in the way.')), JSON.stringify(said));
      });
    }

    for (const buttons of [['Smart Pull'], ['Force Pull', 'Discard and Pull']]) {
      it(`${buttons[0]} is refused when a rebase is opened while its question is answered`, async () => {
        diverged();
        let index = '';
        await run('gongjubao.pull', { buttons, during: () => { index = openOwnRebase(); } });
        assert.notEqual(index, '', `the control: the question was asked ${JSON.stringify(said)}`);
        untouched(index);
        assert.ok(said.some((text) => text.startsWith('Could not pull: a rebase is in progress')), JSON.stringify(said));
      });
    }

    it('Update Project leaves a repository alone in which the user has a bisect open', async () => {
      diverged();
      git('bisect', 'start');
      try {
        await run('gongjubao.updateProject');
        assert.equal(git('stash', 'list'), '', JSON.stringify(said));
        assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'MY WORK\n');
        assert.ok(said.some((text) => text.includes('skipped: a bisect is in progress')), JSON.stringify(said));
      } finally {
        git('reset', '-q', '--hard', 'HEAD');
        git('bisect', 'reset');
      }
    });
  });

  /**
   * Git 2.25 and 2.29 save the stash entry, then fail ("t.txt: wrong type") on a typechange.
   * Stash and Continue names that entry; Update Project, Smart Pull, Smart Checkout and
   * Force Checkout said only that nothing could be stashed. Played here, as in IT-CNF-052, by the
   * real push answered with that failure.
   */
  describe('a stash push that fails after making its entry names the entry (REQ-SYN-022, REQ-BRN-022)', function () {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
    let start = '';
    let away = '';
    let run: ((args: readonly string[], ...rest: unknown[]) => Promise<Record<string, unknown>>) | undefined;
    let said: string[] = [];

    beforeEach(async () => {
      await reset();
      await hideBranches();
      start = git('rev-parse', 'HEAD').trim();
      const executor = (await api()).repositories.git as unknown as { run: (args: readonly string[], ...rest: unknown[]) => Promise<Record<string, unknown>> };
      run = executor.run;
      const real = run;
      executor.run = async function (this: unknown, args, ...rest) {
        const result = await real.call(this, args, ...rest);
        return args[0] === 'stash' && args[1] === 'push' ? { ...result, exitCode: 1, stderr: 'error: t.txt: wrong type' } : result;
      };
    });
    afterEach(async () => {
      if (run) ((await api()).repositories.git as unknown as { run: unknown }).run = run;
      run = undefined;
      if (away) rmSync(away, { recursive: true, force: true });
      away = '';
      git('stash', 'clear');
      git('checkout', '-q', '--force', 'main');
      git('reset', '-q', '--hard', start);
      try {
        git('branch', '-D', 'other');
      } catch {
        // Not made by this case.
      }
      git('push', '-q', '--force', 'origin', 'HEAD:main');
      await reset();
    });

    /** Run `command` with every notification recorded and the warnings answered with the first of `buttons` they offer. */
    async function answered(buttons: readonly string[], command: string, ...args: unknown[]): Promise<void> {
      await (await api()).repositories.rescan();
      const window = vscode.window as unknown as Record<string, unknown>;
      const saved = { input: window.showInputBox, pick: window.showQuickPick, warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
      said = [];
      const record = (kind: string) => async (text: string, ...rest: unknown[]) => {
        said.push(`${kind}: ${text} [${rest.filter((item) => typeof item === 'string').join(' | ')}]`);
        return rest.find((item) => typeof item === 'string' && buttons.includes(item));
      };
      window.showInputBox = async () => 'main';
      window.showQuickPick = async () => [];
      window.showWarningMessage = record('warning');
      window.showInformationMessage = record('info');
      window.showErrorMessage = record('error');
      try {
        await vscode.commands.executeCommand(command, ...args);
      } finally {
        Object.assign(window, { showInputBox: saved.input, showQuickPick: saved.pick, showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
      }
    }

    /** The entry the failed push made: the control that there is one to name. */
    function made(): string {
      const entry = git('stash', 'list', '--format=%H').trim();
      assert.match(entry, /^(?:[0-9a-f]{64}|[0-9a-f]{40})$/, `the control: the push made its entry ${JSON.stringify(said)}`);
      return entry.slice(0, 12);
    }

    /** `other` changes f.txt, so a local change to it is in the checkout's way. */
    function otherBranch(): void {
      write('f.txt', 'base\n');
      git('add', 'f.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'f');
      git('checkout', '-q', '-b', 'other');
      write('f.txt', 'other\n');
      git('commit', '-q', '--no-gpg-sign', '-am', 'other');
      git('checkout', '-q', 'main');
      write('f.txt', 'MY WORK\n');
    }

    /** Where the entry is, what to check, both one click away. */
    const named = (short: string, again: string, nothing: string): string =>
      `Could not stash your changes: t.txt: wrong type. The stash ${short} was made all the same and may hold your changes staged; `
      + `check the stash and the staged files before you ${again} again. ${nothing} [Show Stash | Show Git Console]`;

    it('Smart Checkout', async () => {
      otherBranch();
      await answered(['Smart Checkout'], 'gongjubao.checkoutBranch', { name: 'other', kind: 'localBranch' });
      const short = made();
      assert.ok(said.includes(`error: ${named(short, 'check out', 'Nothing was checked out.')}`), JSON.stringify(said));
      assert.equal(git('branch', '--show-current').trim(), 'main', 'nothing was checked out');
    });

    it('Force Checkout', async () => {
      otherBranch();
      await answered(['Force Checkout', 'Discard and Check Out'], 'gongjubao.checkoutBranch', { name: 'other', kind: 'localBranch' });
      const short = made();
      assert.ok(said.includes(`error: Could not set your changes aside: t.txt: wrong type. The stash ${short} was made all the same and may hold your changes staged; check the stash and the staged files before you check out again. Nothing was checked out. [Show Stash | Show Git Console]`), JSON.stringify(said));
      assert.equal(git('branch', '--show-current').trim(), 'main', 'nothing was checked out');
    });

    for (const [name, buttons, start] of [['Smart Pull', ['Smart Pull'], 'Could not stash your changes'], ['Force Pull', ['Force Pull', 'Discard and Pull'], 'Could not set your changes aside']] as const) it(name, async () => {
      // Committed and pushed here, then changed by somebody else, so the local change blocks the pull.
      write('f.txt', 'base\n');
      git('add', 'f.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'f');
      git('push', '-q', 'origin', 'HEAD:main');
      away = mkdtempSync(join(tmpdir(), 'gongjubao-stash-left-'));
      execFileSync('git', ['clone', '-q', git('remote', 'get-url', 'origin').trim(), away], { env });
      writeFileSync(join(away, 'f.txt'), 'remote\n');
      for (const args of [['-c', 'user.name=Else', '-c', 'user.email=e@t.invalid', 'commit', '-q', '--no-gpg-sign', '-am', 'remote'], ['push', '-q', 'origin', 'HEAD:main']]) {
        execFileSync('git', args, { cwd: away, env });
      }
      write('f.txt', 'MY WORK\n');
      const head = git('rev-parse', 'HEAD').trim();
      await answered(buttons, 'gongjubao.pull');
      const short = made();
      assert.ok(said.includes(`error: ${named(short, 'pull', 'Nothing was pulled.').replace('Could not stash your changes', start)}`), JSON.stringify(said));
      assert.equal(git('rev-parse', 'HEAD').trim(), head, 'nothing was pulled');
    });

    it('Update Project', async () => {
      write('f.txt', 'base\n');
      git('add', 'f.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'f');
      write('f.txt', 'MY WORK\n');
      await answered([], 'gongjubao.updateProject');
      const short = made();
      assert.ok(said.some((each) => each.includes(`could not stash the working tree: the stash ${short} was made all the same and may hold your changes staged; check the stash and the staged files before you update again`)), JSON.stringify(said));
    });
  });
});
