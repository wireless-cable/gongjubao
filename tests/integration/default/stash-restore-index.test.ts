import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as vscode from 'vscode';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { api, reset, write, git, root, waitFor } from '../support/harness';

/**
 * Update Project, smart pull and smart checkout
 * set the working tree aside with `stash push` and put it back with `popStash`; a pop
 * without `--index` brings a staged change back unstaged (`M ` → ` M`). Shown here with Update
 * Project against a remote that cannot be reached: the update fails, the stash is popped, and the
 * staged change must still be staged.
 *
 * @covers REQ-SYN-022, REQ-BRN-022
 */
describe('IT-SYN-022 — what was staged before an update is staged after it', function () {
  this.timeout(60_000);
  let url = '';
  let tracking = '';
  let scratch = '';

  beforeEach(async () => {
    answers = {};
    await reset();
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

  it('where git cannot restore the staging, the changes come back unstaged and the entry is kept', async () => {
    // Upstream changes line 7, the staged change is line 5,
    // so the index's patch no longer applies ("conflicts in index. Try without --index.").
    upstreamAhead(() => {
      write('a.txt', lines('a', { 7: 'a line 7 UPSTREAM' }));
      git('add', '--', 'a.txt');
    });
    write('a.txt', lines('a', { 5: 'a line 5 staged' }));
    git('add', '--', 'a.txt');
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=no'), 'M  a.txt\n', 'the control: staged');

    await updateProject();

    assert.equal(readFileSync(join(root(), 'a.txt'), 'utf8'), lines('a', { 5: 'a line 5 staged', 7: 'a line 7 UPSTREAM' }), 'the update arrived and the change came back');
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
      write('a.txt', lines('a', { 7: 'a line 7 UPSTREAM' }));
      write('n.txt', 'upstream n\n');
      git('add', '--', 'a.txt', 'n.txt');
    });
    write('a.txt', lines('a', { 5: 'a line 5 staged' }));
    git('add', '--', 'a.txt');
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
      write('a.txt', lines('a', { 7: 'a line 7 UPSTREAM' }));
      git('add', '--', 'a.txt');
    });
    write('a.txt', lines('a', { 5: 'a line 5 staged' }));
    git('add', '--', 'a.txt');
    answers = { 'Restored your changes': 'Drop Stash', 'Drop Stash ': 'Drop Stash' };

    await updateProject(() => waitFor(async () => git('stash', 'list') === '', 'the kept entry to be dropped'));

    const modal = warnings.find((each) => each.text.startsWith('Drop Stash '));
    // §9.2's confirmation, by its commit and subject, never by position.
    assert.match(modal?.text ?? '', /^Drop Stash [0-9a-f]{12}\?$/, JSON.stringify(warnings));
    assert.match(JSON.stringify(modal?.items), /^\[\{"modal":true,"detail":"\\"gongjubao: update workspace [^"\\]*\\"\. Its changes are kept nowhere else\."\},"Drop Stash"\]$/, JSON.stringify(modal?.items));
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=no'), ' M a.txt\n', 'dropping the entry changed no file');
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

    it('Smart Pull', async () => {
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
      await answered(['Smart Pull'], 'gongjubao.pull');
      const short = made();
      assert.ok(said.includes(`error: ${named(short, 'pull', 'Nothing was pulled.')}`), JSON.stringify(said));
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
