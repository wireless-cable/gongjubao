import * as assert from 'node:assert/strict';
import { existsSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, statusOf } from '../support/harness';

/**
 * IT-CNF-050 — a Continue git refuses for unstaged changes says so, and names them.
 *
 * @covers REQ-CNF-050, REQ-APL-011
 *
 * Measured on git 2.56: `git rebase --continue` with every conflict resolved and staged
 * but any tracked file changed and not staged (an unrelated one, or a resolved file edited again)
 * exits 1 with "You must edit all merge conflicts and then mark them as resolved using git add" —
 * git's own wording, which names no file and says the opposite of what is wrong. `merge`,
 * `cherry-pick` and `revert --continue` go through in the same state; untracked files do not stop a
 * rebase. git writes that refusal to stdout, so without the fix the extension, which reports stderr's last
 * line, said "Could not continue in workspace: git exited 1.".
 */
describe('IT-CNF-050 — a refused Continue says why and names the files', function () {
  this.timeout(60_000);

  type Window = Record<string, unknown>;
  let said: string[] = [];
  let restore: () => void = () => undefined;

  beforeEach(async () => {
    await reset();
    const window = vscode.window as unknown as Window;
    const [warn, error, info] = [window.showWarningMessage, window.showErrorMessage, window.showInformationMessage];
    said = [];
    const record = (kind: string) => async (text: string) => { said.push(`${kind}: ${text}`); return undefined; };
    window.showWarningMessage = record('warning');
    window.showErrorMessage = record('error');
    window.showInformationMessage = record('info');
    restore = () => {
      window.showWarningMessage = warn;
      window.showErrorMessage = error;
      window.showInformationMessage = info;
    };
  });
  afterEach(async () => {
    restore();
    for (const args of [['rebase', '--abort'], ['update-ref', '-d', 'REBASE_HEAD'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'topic'], ['branch', '-D', 'up']]) {
      try {
        git(...args);
      } catch {
        // Already in that state.
      }
    }
    await reset();
  });

  /** A rebase of two commits stopped on the first, a.txt and b.txt conflicted, both then resolved and staged. */
  async function resolvedRebaseStop(base: Record<string, string> = {}): Promise<string> {
    for (const file of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) write(file, base[file] ?? 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-B', 'up');
    for (const file of ['a.txt', 'b.txt', 'c.txt']) write(file, 'up\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'up');
    git('checkout', '-q', '-B', 'topic', 'HEAD~1');
    write('a.txt', 'topic\n');
    write('b.txt', 'topic\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'topic 1');
    write('c.txt', 'topic\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'topic 2');
    try {
      git('rebase', 'up');
    } catch {
      // Stops on topic 1.
    }
    assert.equal(statusOf('a.txt'), 'UU', 'the control: the rebase stopped on a conflict');
    write('a.txt', 'resolved\n');
    write('b.txt', 'resolved\n');
    git('add', '--', 'a.txt', 'b.txt');
    return git('rev-parse', 'HEAD').trim();
  }

  const continueRebase = async (): Promise<void> => {
    const extension = await api();
    await extension.repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.continueOperation', extension.repositories.all[0]?.root);
  };

  it('the control: with nothing unstaged, Continue applies the commit and stops on the next conflict', async () => {
    const stop = await resolvedRebaseStop();
    await continueRebase();
    assert.notEqual(git('rev-parse', 'HEAD').trim(), stop, 'the commit was not applied');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'topic 1');
    assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), 'stopped on topic 2');
  });

  it('names an unrelated unstaged file, not git\'s "mark them as resolved"', async () => {
    const stop = await resolvedRebaseStop();
    write('d.txt', 'an edit of mine, not staged\n');
    await continueRebase();
    assert.equal(git('rev-parse', 'HEAD').trim(), stop, 'nothing was applied');
    assert.equal(statusOf('d.txt'), ' M', 'the unstaged edit is left as it was');
    const text = said.join('\n');
    assert.match(text, /d\.txt/, `the file was not named: ${JSON.stringify(said)}`);
    assert.doesNotMatch(text, /mark them as resolved|git exited/, `git's line was the reason: ${JSON.stringify(said)}`);
  });

  it('names the files when the check found none and git refused all the same (the fallback)', async () => {
    // As if d.txt changed between the check and git: the check's read answers nothing once, so git
    // runs, refuses on stdout, and the files are read again for the message.
    const stop = await resolvedRebaseStop();
    write('d.txt', 'an edit of mine, not staged\n');
    const executor = (await api()).repositories.git as unknown as { textOrNull: (args: readonly string[], options: unknown) => Promise<string | null> };
    const textOrNull = executor.textOrNull;
    let skipped = 0;
    executor.textOrNull = async (args, options) => {
      if (skipped === 0 && args[0] === 'status' && args.includes('--untracked-files=no')) {
        skipped += 1;
        return '';
      }
      return textOrNull.call(executor, args, options);
    };
    try {
      await continueRebase();
    } finally {
      executor.textOrNull = textOrNull;
    }
    assert.equal(skipped, 1, 'the control: the check ran and was answered with nothing');
    assert.equal(git('rev-parse', 'HEAD').trim(), stop, 'nothing was applied');
    const text = said.join('\n');
    assert.match(text, /was not started: .*d\.txt has changes that are not/, `the file was not named: ${JSON.stringify(said)}`);
    assert.doesNotMatch(text, /mark them as resolved|git exited/, `git's line was the reason: ${JSON.stringify(said)}`);
  });

  /** Run `work` with a repository setting, removed again after. */
  async function withConfig(key: string, value: string, work: () => Promise<void>): Promise<void> {
    git('config', key, value);
    try {
      await work();
    } finally {
      git('config', '--unset', key);
    }
  }

  it('does as git does for a file whose only change is its line endings under core.autocrlf', async () => {
    // Committed with LF, then core.autocrlf=true and the file rewritten with CRLF. Before git 2.98 the file counts as
    // changed and git refuses, while `git diff --name-only` lists nothing. Git 2.98 converts it first and continues.
    const stop = await resolvedRebaseStop();
    await withConfig('core.autocrlf', 'true', async () => {
      write('d.txt', 'base\r\n');
      const changed = git('--no-optional-locks', 'status', '--porcelain', '--', 'd.txt').slice(0, 2);
      await continueRebase();
      const text = said.join('\n');
      if (changed === '') {
        assert.notEqual(git('rev-parse', 'HEAD').trim(), stop, `git sees no change, and nothing was applied: ${JSON.stringify(said)}`);
        assert.doesNotMatch(text, /was not started/, 'a refusal git would not have made');
      } else {
        assert.equal(changed, ' M');
        assert.equal(git('rev-parse', 'HEAD').trim(), stop, 'nothing was applied');
        assert.match(text, /was not started: .*d\.txt has changes that are not/, `the file was not named: ${JSON.stringify(said)}`);
      }
    });
  });

  it('names a file git sees changed only through an attribute', async () => {
    // Committed with CRLF; `text` makes git compare it with LF, so the file counts as changed with no edit.
    const stop = await resolvedRebaseStop({ 'd.txt': 'base\r\n' });
    const attributes = join(root(), '.git', 'info', 'attributes');
    writeFileSync(attributes, 'd.txt text\n');
    try {
      const later = new Date(Date.now() + 5_000);
      utimesSync(join(root(), 'd.txt'), later, later);
      assert.equal(statusOf('d.txt'), ' M', 'the control: git sees a change');
      await continueRebase();
      assert.equal(git('rev-parse', 'HEAD').trim(), stop, 'nothing was applied');
      assert.match(said.join('\n'), /was not started: .*d\.txt has changes that are not/, `the file was not named: ${JSON.stringify(said)}`);
    } finally {
      rmSync(attributes, { force: true });
    }
  });

  it('does not refuse for a file only touched while diff.autoRefreshIndex is off (the review\'s N1)', async () => {
    // `git diff --name-only` listed the touched file, git continued: a refusal git would not make.
    const stop = await resolvedRebaseStop();
    await withConfig('diff.autoRefreshIndex', 'false', async () => {
      const later = new Date(Date.now() + 5_000);
      utimesSync(join(root(), 'd.txt'), later, later);
      await continueRebase();
    });
    assert.notEqual(git('rev-parse', 'HEAD').trim(), stop, `the commit was not applied: ${JSON.stringify(said)}`);
    assert.doesNotMatch(said.join('\n'), /was not started/, 'a refusal git would not have made');
  });

  it('names a resolved file edited again after it was staged', async () => {
    const stop = await resolvedRebaseStop();
    write('a.txt', 'resolved, then edited again\n');
    await continueRebase();
    assert.equal(git('rev-parse', 'HEAD').trim(), stop, 'nothing was applied');
    assert.equal(statusOf('a.txt'), 'MM', 'the staged resolution and the later edit are both kept');
    const text = said.join('\n');
    assert.match(text, /a\.txt/, `the file was not named: ${JSON.stringify(said)}`);
    assert.doesNotMatch(text, /mark them as resolved|git exited/, `git's line was the reason: ${JSON.stringify(said)}`);
  });
});
