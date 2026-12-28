import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, hideBranches, reset, write, git, root } from '../support/harness';

/**
 * Force Pull's *Discard and Pull* on a file with staged and unstaged changes. Without the fix
 * it ran `checkout -- f`, which restores from the index: the unstaged half
 * was lost, the staged half still blocked the pull, and the second pull failed in silence.
 *
 * @covers REQ-SYN-011
 */
describe('IT-SYN-011 — Force Pull sets local changes aside where they can be got back', function () {
  this.timeout(60_000);
  const remote = (): string => `${root()}-remote.git`;
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  let away = '';
  let start = '';

  beforeEach(async () => {
    await reset();
    await hideBranches();
    start = git('rev-parse', 'HEAD').trim();
  });
  afterEach(() => {
    if (away) rmSync(away, { recursive: true, force: true });
    away = '';
    git('stash', 'clear');
    git('reset', '-q', '--hard', start);
    git('push', '-q', '--force', 'origin', 'HEAD:main');
  });

  /** Commit `base` locally and push it, then let somebody else push `remote` on top. */
  function remoteChanges(base: Record<string, string>, remoteFiles: Record<string, string>): void {
    for (const [name, text] of Object.entries(base)) write(name, text);
    git('add', '--', ...Object.keys(base));
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('push', '-q', 'origin', 'HEAD:main');
    away = mkdtempSync(join(tmpdir(), 'gongjubao-force-pull-'));
    execFileSync('git', ['clone', '-q', remote(), away], { env });
    for (const [name, text] of Object.entries(remoteFiles)) writeFileSync(join(away, name), text);
    for (const args of [['add', '-A'], ['-c', 'user.name=Else', '-c', 'user.email=e@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'remote'], ['push', '-q', 'origin', 'HEAD:main']]) {
      execFileSync('git', args, { cwd: away, env });
    }
  }

  /** Pull, answered Force Pull and Discard and Pull; what was said. */
  async function forcePull(): Promise<string[]> {
    const { repositories } = await api();
    await repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { input: window.showInputBox, pick: window.showQuickPick, warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    const said: string[] = [];
    window.showInputBox = async () => 'main';
    window.showQuickPick = async () => [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      said.push(`warn: ${text}`);
      return rest.find((item) => item === 'Force Pull' || item === 'Discard and Pull');
    };
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.pull');
    } finally {
      Object.assign(window, { showInputBox: saved.input, showQuickPick: saved.pick, showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
    }
    return said;
  }

  it('keeps the staged and the unstaged change in a stash, pulls, and says so', async () => {
    remoteChanges({ 'f.txt': 'base\n', 'other.txt': 'base\n' }, { 'f.txt': 'remote\n' });
    write('f.txt', 'staged\n');
    git('add', '--', 'f.txt');
    write('f.txt', 'staged\nand unstaged\n');
    write('other.txt', 'other dirty\n');
    const said = await forcePull();
    assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'remote\n', `the pull did not happen: ${JSON.stringify(said)}`);
    assert.equal(git('show', 'stash@{0}:f.txt'), 'staged\nand unstaged\n', 'the unstaged change was lost');
    assert.equal(git('show', 'stash@{0}^2:f.txt'), 'staged\n', 'the staged change was lost');
    assert.equal(readFileSync(join(root(), 'other.txt'), 'utf8'), 'other dirty\n', 'a file not in the way was touched');
    // Named by its commit, which the next stash cannot renumber.
    assert.ok(said.some((text) => text.includes(`Pulled origin/main`) && text.includes(git('rev-parse', 'refs/stash').trim())), JSON.stringify(said));
  });

  it('sets aside only the file named a[1].txt, not a1.txt, which its name matches as a glob', async () => {
    remoteChanges({ 'a[1].txt': 'base\n' }, { 'a[1].txt': 'remote\n' });
    write('a[1].txt', 'local\n');
    write('a1.txt', 'mine, untracked\n');
    const said = await forcePull();
    assert.equal(readFileSync(join(root(), 'a[1].txt'), 'utf8'), 'remote\n', `the pull did not happen: ${JSON.stringify(said)}`);
    assert.equal(readFileSync(join(root(), 'a1.txt'), 'utf8'), 'mine, untracked\n', 'a1.txt was swept into the stash');
    assert.equal(git('show', 'stash@{0}:a[1].txt'), 'local\n');
  });

  it('sets aside a modified and an untracked file both in the way, and the pull goes through', async () => {
    remoteChanges({ 'f.txt': 'base\n' }, { 'f.txt': 'remote\n', 'new.txt': 'theirs\n' });
    write('f.txt', 'local\n');
    write('new.txt', 'mine\n');
    const said = await forcePull();
    assert.equal(readFileSync(join(root(), 'new.txt'), 'utf8'), 'theirs\n', `the pull did not happen: ${JSON.stringify(said)}`);
    assert.equal(git('show', 'stash@{0}:f.txt'), 'local\n');
    assert.equal(git('show', 'stash@{0}^3:new.txt'), 'mine\n', 'the untracked file was not set aside');
  });

  /** An older stash of the user's, which a message must never name as where these changes went. */
  function olderStash(): string {
    write('older.txt', 'older work\n');
    git('stash', 'push', '--include-untracked', '-q', '-m', 'the user\'s older stash', '--', 'older.txt');
    return git('rev-parse', 'refs/stash').trim();
  }

  it('sets aside a file whose name begins with a space, and never names an older stash', async () => {
    remoteChanges({ ' lead.txt': 'base\n' }, { ' lead.txt': 'remote\n' });
    const older = olderStash();
    write(' lead.txt', 'local\n');
    const said = await forcePull();
    assert.ok(!said.some((text) => text.includes(older)), `an older stash was named: ${JSON.stringify(said)}`);
    assert.equal(readFileSync(join(root(), ' lead.txt'), 'utf8'), 'remote\n', `the pull did not happen: ${JSON.stringify(said)}`);
    assert.equal(git('show', 'stash@{0}: lead.txt'), 'local\n');
  });

  it('stops before the pull when nothing could be set aside (a name with a newline), naming no stash', async () => {
    remoteChanges({ 'nl\nname': 'base\n' }, { 'nl\nname': 'remote\n' });
    const older = olderStash();
    write('nl\nname', 'local\n');
    const said = await forcePull();
    assert.ok(!said.some((text) => text.includes(older)), `an older stash was named: ${JSON.stringify(said)}`);
    assert.match(said.join('\n'), /Nothing was set aside/);
    assert.equal(readFileSync(join(root(), 'nl\nname'), 'utf8'), 'local\n', 'the file in the way was changed');
    assert.equal(git('rev-parse', 'refs/stash').trim(), older, 'a stash was made');
  });
});
