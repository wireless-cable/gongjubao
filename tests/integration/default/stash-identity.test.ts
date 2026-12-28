import * as assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, hideBranches, trustFolder } from '../support/harness';

/**
 * A stash is its commit, not its position, Force
 * Checkout keeps a backup, and deleting or pruning a worktree says what is lost.
 * Each case is checked with git from outside the extension.
 */
type Window = Record<string, unknown>;

async function withStubs<T>(stubs: Record<string, unknown>, body: () => Thenable<T>): Promise<T> {
  const window = vscode.window as unknown as Window;
  const saved = Object.fromEntries(Object.keys(stubs).map((name) => [name, window[name]]));
  Object.assign(window, stubs);
  try {
    return await body();
  } finally {
    Object.assign(window, saved);
  }
}

/** A stash of `file` with `content`, named `name`; its commit. */
function stashOf(file: string, content: string, name: string): string {
  write(file, content);
  git('stash', 'push', '--include-untracked', '-q', '-m', name, '--', file);
  return git('rev-parse', 'refs/stash').trim();
}

const stashes = (): string[] => git('stash', 'list', '--format=%gs').split('\n').filter(Boolean);

/** @covers REQ-SHV-005 */
describe('IT-SHV-005 — Drop removes the stash that was picked, though another was made meanwhile', function () {
  this.timeout(30_000);
  before(hideBranches);
  beforeEach(async () => reset());
  afterEach(() => git('stash', 'clear'));

  it('drops A, not the stash that moved into its position', async () => {
    const a = stashOf('a.txt', 'A\n', 'A');
    stashOf('b.txt', 'B\n', 'B');
    await (await api()).repositories.rescan();
    const asked: string[] = [];
    let pass = 0;
    await withStubs({
      showQuickPick: async (items: Array<{ entry?: { message: string }; id?: string }>) => {
        pass += 1;
        if (pass === 1) return items.find((item) => item.entry?.message === 'A');
        // Another program stashes while the action is being chosen: A moves to stash@{2}.
        stashOf('c.txt', 'C\n', 'C');
        return items.find((item) => item.id === 'drop');
      },
      showWarningMessage: async (text: string, ...rest: unknown[]) => {
        asked.push(`${text} ${JSON.stringify(rest)}`);
        return rest.find((item) => item === 'Drop Stash');
      },
    }, () => vscode.commands.executeCommand('gongjubao.showStash'));
    assert.deepEqual(stashes().map((subject) => subject.replace(/^On \S+: /, '')), ['C', 'B'], 'the wrong stash was dropped');
    // Drop, as the action is labelled, not the reference implementation's Remove.
    // By its commit: the position it was picked at is somebody else's by now.
    assert.deepEqual(asked, [`Drop Stash ${a.slice(0, 12)}? [{"modal":true,"detail":"\\"A\\". Its changes are kept nowhere else."},"Drop Stash"]`]);
  });
  it('Clear asks in Drop\'s shape, and declined clears nothing', async () => {
    stashOf('a.txt', 'A\n', 'A');
    stashOf('b.txt', 'B\n', 'B');
    await (await api()).repositories.rescan();
    const asked: string[] = [];
    let answer: string | undefined;
    const clear = () => withStubs({
      showQuickPick: async (items: Array<{ entry?: { message: string }; id?: string }>) =>
        items.find((item) => item.entry?.message === 'A') ?? items.find((item) => item.id === 'clear'),
      showWarningMessage: async (text: string, ...rest: unknown[]) => {
        asked.push(`${text} ${JSON.stringify(rest)}`);
        return rest.find((item) => item === answer);
      },
    }, () => vscode.commands.executeCommand('gongjubao.showStash'));
    await clear();
    // The prompt is a short question and the detail names the count in words, not a bare "(2)".
    assert.deepEqual(asked, ['Clear All Stashes? [{"modal":true,"detail":"2 stashes. This cannot be undone."},"Clear All Stashes"]']);
    assert.equal(stashes().length, 2, 'declined: nothing was cleared');
    answer = 'Clear All Stashes';
    await clear();
    assert.deepEqual(stashes(), [], 'cleared once confirmed');
  });
});

/** @covers REQ-BRN-021, REQ-BRN-022 */
describe('IT-BRN-022 — Smart Checkout restores its own stash, not one made during the checkout', function () {
  this.timeout(30_000);
  before(hideBranches);
  const hook = () => join(root(), '.git', 'hooks', 'post-checkout');
  beforeEach(async () => {
    await reset();
    write('f.txt', 'base\n');
    git('add', 'f.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'f');
    git('checkout', '-q', '-b', 'other');
    write('f.txt', 'other\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'other');
    git('checkout', '-q', 'main');
  });
  afterEach(() => {
    rmSync(hook(), { force: true });
    git('stash', 'clear');
    git('checkout', '-q', '--force', 'main');
    git('reset', '-q', '--hard', 'HEAD~1');
    git('branch', '-D', 'other');
  });

  it('pops its own entry, and the hook\'s stash stays', async () => {
    write('f.txt', 'MY WORK\n');
    // A post-checkout hook that stashes a file of its own, as another program might.
    writeFileSync(hook(), '#!/bin/sh\necho hook > hook.txt\ngit stash push --include-untracked -q -m "from the hook" -- hook.txt\n');
    chmodSync(hook(), 0o755);
    await (await api()).repositories.rescan();
    await withStubs({
      showWarningMessage: async (_text: string, ...rest: unknown[]) => rest.find((item) => item === 'Smart Checkout'),
      showErrorMessage: async () => undefined,
    }, () => vscode.commands.executeCommand('gongjubao.checkoutBranch', { name: 'other', kind: 'localBranch' }));
    assert.equal(git('branch', '--show-current').trim(), 'other');
    assert.ok(stashes().some((subject) => subject.endsWith('from the hook')), `the hook's stash was popped: ${stashes()}`);
    assert.ok(!existsSync(join(root(), 'hook.txt')), 'the hook\'s file came back: its stash was popped instead of ours');
  });
});

/** @covers REQ-BRN-021 */
describe('IT-BRN-023 — Force Checkout keeps a backup of every local change', function () {
  this.timeout(30_000);
  before(hideBranches);
  beforeEach(async () => {
    await reset();
    write('a.txt', 'base\n');
    write('b.txt', 'base\n');
    git('add', 'a.txt', 'b.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'ab');
    git('checkout', '-q', '-b', 'other');
    write('a.txt', 'a-other\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'other');
    git('checkout', '-q', 'main');
  });
  afterEach(() => {
    git('stash', 'clear');
    git('checkout', '-q', '--force', 'main');
    git('clean', '-fdq');
    git('reset', '-q', '--hard', 'HEAD~1');
    git('branch', '-D', 'other');
  });

  it('checks out, and the stash holds the file in the way, another change, a staged file and an untracked one', async () => {
    write('a.txt', 'MY a\n');
    write('b.txt', 'MY b\n');
    write('c.txt', 'staged c\n');
    git('add', 'c.txt');
    write('u.txt', 'untracked u\n');
    await (await api()).repositories.rescan();
    const said: string[] = [];
    await withStubs({
      showWarningMessage: async (_text: string, ...rest: unknown[]) =>
        rest.find((item) => item === 'Force Checkout' || item === 'Discard and Check Out'),
      showInformationMessage: async (text: string) => { said.push(text); return undefined; },
      showErrorMessage: async (text: string) => { said.push(text); return undefined; },
    }, () => vscode.commands.executeCommand('gongjubao.checkoutBranch', { name: 'other', kind: 'localBranch' }));
    assert.equal(git('branch', '--show-current').trim(), 'other', JSON.stringify(said));
    const backup = git('rev-parse', 'refs/stash').trim();
    assert.equal(git('show', `${backup}:a.txt`), 'MY a\n', 'the file in the way was not kept');
    assert.equal(git('show', `${backup}:b.txt`), 'MY b\n', 'the other change was not kept');
    assert.equal(git('show', `${backup}^2:c.txt`), 'staged c\n', 'the staged file was not kept');
    assert.equal(git('show', `${backup}^3:u.txt`), 'untracked u\n', 'the untracked file was not kept');
    assert.ok(said.some((text) => text.includes(backup)), `the message does not name the stash: ${JSON.stringify(said)}`);
  });
});

/** @covers REQ-BRN-062, REQ-BRN-063 */
describe('IT-BRN-062 — deleting or pruning a worktree says what is lost', function () {
  this.timeout(30_000);
  before(hideBranches);
  let place = '';
  beforeEach(async () => {
    await reset();
    place = mkdtempSync(join(tmpdir(), 'gongjubao-wt-'));
  });
  afterEach(() => {
    try { git('worktree', 'remove', '--force', join(place, 'wt')); } catch { /* gone */ }
    git('worktree', 'prune');
    rmSync(place, { recursive: true, force: true });
  });

  async function asked(command: string, argument?: unknown): Promise<string[]> {
    const details: string[] = [];
    await withStubs({
      showWarningMessage: async (text: string, options?: { detail?: string }) => { details.push(`${text}\n${options?.detail ?? ''}`); return undefined; },
    }, () => vscode.commands.executeCommand(command, argument));
    return details;
  }

  it('names the ignored files a delete would remove, and the commit only that worktree had', async () => {
    const wt = join(place, 'wt');
    git('worktree', 'add', '-q', '--detach', wt);
    const git2 = (...args: string[]) => git('-C', wt, ...args);
    writeFileSync(join(wt, '.gitignore'), 'secret.env\n');
    writeFileSync(join(wt, 'secret.env'), 'TOKEN=1\n');
    git2('add', '.gitignore');
    git2('-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'only here');
    const only = git2('rev-parse', 'HEAD').trim();
    const head = git('worktree', 'list', '--porcelain').split('\n\n').find((block) => block.startsWith(`worktree ${wt}`));
    assert.ok(head, 'the control: the worktree is listed');
    const details = await asked('gongjubao.removeWorktree', { path: wt, branch: null, head: only, locked: false, prunable: null, root: root() });
    assert.match(details.join('\n'), /secret\.env/, `the ignored file was not named: ${JSON.stringify(details)}`);
    assert.match(details.join('\n'), new RegExp(only.slice(0, 12)), 'the commit only the worktree has was not named');
    assert.ok(existsSync(join(wt, 'secret.env')), 'the stubbed dialog was answered: nothing may be deleted');
  });

  it('says git will refuse a worktree with uncommitted or untracked files, and offers no delete', async () => {
    const wt = join(place, 'wt');
    git('worktree', 'add', '-q', '--detach', wt);
    writeFileSync(join(wt, 'notes.txt'), 'mine\n');
    const said: { text: string; buttons: unknown[] }[] = [];
    await withStubs({
      showWarningMessage: async (text: string, ...rest: unknown[]) => { said.push({ text, buttons: rest }); return rest.find((item) => item === 'Delete Worktree'); },
    }, () => vscode.commands.executeCommand('gongjubao.removeWorktree', { path: wt, branch: null, head: '', locked: false, prunable: null, root: root() }));
    console.log(`IT-BRN-062 dirty worktree: ${JSON.stringify(said.map((each) => each.text))}`);
    // The control: cf380fcb asked "Uncommitted changes in it are lost", which git does not do (it refuses).
    assert.ok(!said.some((each) => /are lost/.test(each.text)), `it still says the changes are lost: ${JSON.stringify(said)}`);
    assert.ok(!said.some((each) => each.buttons.includes('Delete Worktree')), 'a delete was offered that git refuses');
    assert.ok(said.some((each) => each.text.includes(wt) && /uncommitted changes or untracked files/.test(each.text)), JSON.stringify(said));
    assert.ok(existsSync(join(wt, 'notes.txt')));
  });

  it('names the commit a prune makes unreachable', async () => {
    const wt = join(place, 'wt');
    git('worktree', 'add', '-q', '--detach', wt);
    git('-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'only here');
    const only = git('-C', wt, 'rev-parse', 'HEAD').trim();
    rmSync(wt, { recursive: true, force: true });
    const details = await asked('gongjubao.pruneWorktrees');
    assert.match(details.join('\n'), new RegExp(only.slice(0, 12)), `the unreachable commit was not named: ${JSON.stringify(details)}`);
    // Through git, not `.git/worktrees/wt/HEAD`: in a reftable repository that file is a stub (REQ-GIT-050).
    assert.ok(git('worktree', 'list', '--porcelain').includes(`HEAD ${only}`), 'the stubbed dialog was answered: nothing may be pruned');
  });

  /** Run `command`, answering its modal with `button`; what was said. */
  async function answered(command: string, button: string, argument?: unknown): Promise<string[]> {
    const said: string[] = [];
    await withStubs({
      showWarningMessage: async (text: string, ...rest: unknown[]) => { said.push(text); return rest.find((item) => item === button); },
      showInformationMessage: async (text: string) => { said.push(text); return undefined; },
      showErrorMessage: async (text: string) => { said.push(text); return undefined; },
    }, () => vscode.commands.executeCommand(command, argument));
    return said;
  }
  const kept = (): string => git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/gongjubao');

  it('keeps the commit a prune would make unreachable, under refs/gongjubao, and says so', async () => {
    const wt = join(place, 'wt');
    git('worktree', 'add', '-q', '--detach', wt);
    git('-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'only here');
    const only = git('-C', wt, 'rev-parse', 'HEAD').trim();
    rmSync(wt, { recursive: true, force: true });
    const said = await answered('gongjubao.pruneWorktrees', 'Prune');
    assert.ok(!existsSync(join(root(), '.git', 'worktrees', 'wt')), `the record was not pruned: ${JSON.stringify(said)}`);
    assert.match(kept(), new RegExp(`^${only} refs/gongjubao/pruned/`, 'm'), 'the commit is unreachable after the prune');
    assert.ok(said.some((text) => text.includes('refs/gongjubao/pruned/')), JSON.stringify(said));
    // Named by time and commit, so its age is in the name.
    assert.match(kept(), new RegExp(`^${only} refs/gongjubao/pruned/\\d{13}-${only}$`, 'm'));
    for (const ref of kept().split('\n').filter((line) => line.startsWith(only)).map((line) => line.split(' ')[1] ?? '')) git('update-ref', '-d', ref);
  });

  // deletenest (shipped data loss, verified on git 2.56): `git worktree remove` deletes an ignored folder whole, and
  // a nested repository's own work with it — reported only as "1 ignored file is deleted: ign/". Each case builds a
  // linked worktree on a branch of its own (so no commit is left unreachable) holding a nested repository.
  describe('a repository nested in the worktree (deletenest)', () => {
    const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'protocol.file.allow=always'];
    const at = (cwd: string, ...args: string[]) => git('-C', cwd, ...ID, ...args);
    const commit = (cwd: string, text: string) => at(cwd, 'commit', '-q', '--no-gpg-sign', '-m', text);
    let wt = '';
    let source = '';
    /** The linked worktree, `ign/` ignored there, and a repository of its own to nest. */
    const setUp = () => {
      wt = join(place, 'wt');
      git('worktree', 'add', '-q', '-b', 'it-062-nest', wt);
      writeFileSync(join(wt, '.gitignore'), 'ign/\n');
      at(wt, 'add', '.gitignore');
      commit(wt, 'ignore ign/');
      source = join(place, 'source');
      git('init', '-q', '-b', 'main', source);
      writeFileSync(join(source, 'f'), 'f\n');
      at(source, 'add', 'f');
      commit(source, 'seed');
    };
    const row = () => ({ path: wt, branch: 'it-062-nest', head: '', locked: false, prunable: null, root: root() });
    const dirty = (repository: string) => {
      writeFileSync(join(repository, 'f'), 'my unsaved work\n');
      writeFileSync(join(repository, 'new.txt'), 'new\n');
    };
    /** Every dialog's text and detail, the modal answered with `button`. */
    const run = async (button: string | undefined) => {
      const said: string[] = [];
      await withStubs({
        showWarningMessage: async (text: string, ...rest: unknown[]) => {
          const options = rest[0] as { detail?: string } | undefined;
          said.push(`${text}\n${typeof options === 'object' && options?.detail ? options.detail : ''}`);
          return rest.find((item) => item === button);
        },
        showInformationMessage: async (text: string) => { said.push(text); return undefined; },
        showErrorMessage: async (text: string) => { said.push(text); return undefined; },
      }, () => vscode.commands.executeCommand('gongjubao.removeWorktree', row()));
      return said.join('\n---\n');
    };
    afterEach(() => {
      try { git('worktree', 'remove', '--force', '--force', wt); } catch { /* gone */ }
      git('worktree', 'prune');
      try { git('branch', '-D', 'it-062-nest'); } catch { /* never made */ }
    });

    it('(a) a worktree of another repository in an ignored folder, with changes: not deleted, named as a repository', async () => {
      setUp();
      const ign = join(wt, 'ign');
      at(source, 'worktree', 'add', '-q', '-b', 'nested', ign);
      dirty(ign);
      assert.match(at(ign, 'status', '--porcelain'), /^ M f$/m, 'the control: the nested worktree has a change');
      const said = await run('Delete Worktree');
      console.log(`IT-BRN-062 (a): ${JSON.stringify(said)}`);
      assert.equal(readFileSync(join(ign, 'f'), 'utf8'), 'my unsaved work\n', `the nested worktree's change was deleted: ${said}`);
      assert.ok(existsSync(join(ign, 'new.txt')), 'its new file was deleted');
      assert.doesNotMatch(said, /ignored file is deleted/, 'the repository was named as an ignored file');
      assert.match(said, /ign\/? is a worktree of the repository at .*source.* with 2 changes/);
      assert.ok(existsSync(wt), 'the worktree was deleted with a nested repository\'s changes inside');
    });

    it('(a) a clean worktree of another repository in an ignored folder: removed in its own repository first', async () => {
      setUp();
      const ign = join(wt, 'ign');
      at(source, 'worktree', 'add', '-q', '-b', 'nested', ign);
      // Its repository is outside the workspace: until the user trusts that one, nothing is asked and nothing is deleted.
      const refused = await run('Delete Worktree');
      assert.match(refused, /^Delete Worktree was not started\. The repository "[^"]*ign" is read-only in GongJuBao/);
      assert.doesNotMatch(refused, /Delete the worktree at/);
      assert.ok(existsSync(ign));
      await trustFolder(source);
      const said = await run('Delete Worktree');
      assert.ok(!existsSync(wt), `not deleted: ${said}`);
      assert.doesNotMatch(at(source, 'worktree', 'list', '--porcelain'), /prunable/, 'the nested repository was left a record of a worktree that is gone');
      assert.doesNotMatch(at(source, 'worktree', 'list', '--porcelain'), new RegExp(`worktree ${ign}`));
    });

    it('(a) a repository of its own in an ignored folder, with changes: named with its changes and commits, kept unless confirmed', async () => {
      setUp();
      const ign = join(wt, 'ign');
      git('clone', '-q', '--no-hardlinks', source, ign);
      writeFileSync(join(ign, 'g'), 'g\n');
      at(ign, 'add', 'g');
      commit(ign, 'on no remote');
      dirty(ign);
      const declined = await run(undefined);
      console.log(`IT-BRN-062 (a) clone: ${JSON.stringify(declined)}`);
      assert.doesNotMatch(declined, /ignored file is deleted/, 'the repository was named as an ignored file');
      assert.match(declined, /ign\/? is a repository with 2 changes and 1 commit on no remote/);
      assert.ok(existsSync(join(ign, 'new.txt')), 'declined: nothing may be deleted');
      await run('Delete Worktree');
      assert.ok(!existsSync(wt), 'confirmed: the worktree goes, the repository named in the confirm with it');
    });

    it('(b) an untracked repository: refused, named as a repository', async () => {
      setUp();
      const unt = join(wt, 'unt');
      git('clone', '-q', '--no-hardlinks', source, unt);
      dirty(unt);
      const said = await run('Delete Worktree');
      assert.ok(existsSync(join(unt, 'new.txt')), `deleted: ${said}`);
      assert.match(said, /unt\/? is a repository with 2 changes/);
    });

    it('(c) a submodule with a change: refused, named as a submodule with its change', async () => {
      setUp();
      at(wt, 'submodule', 'add', '-q', source, 'lib');
      commit(wt, 'add lib');
      writeFileSync(join(wt, 'lib', 'f'), 'my unsaved work\n');
      const said = await run('Delete Worktree');
      console.log(`IT-BRN-062 (c): ${JSON.stringify(said)}`);
      assert.equal(readFileSync(join(wt, 'lib', 'f'), 'utf8'), 'my unsaved work\n', `the submodule's change was deleted: ${said}`);
      assert.match(said, /lib\/? is a submodule with 1 change/);
    });

    it('(c) a clean submodule: named, and deleted with the worktree when confirmed (git refuses it without --force)', async () => {
      setUp();
      at(wt, 'submodule', 'add', '-q', source, 'lib');
      commit(wt, 'add lib');
      const said = await run('Delete Worktree');
      console.log(`IT-BRN-062 (c) clean: ${JSON.stringify(said)}`);
      assert.match(said, /lib\/? is a submodule with no changes and no commits on no remote/);
      assert.ok(!existsSync(wt), `not deleted: ${said}`);
    });
  });

  it('leaves no kept ref when git refuses to delete the worktree', async () => {
    const wt = join(place, 'wt');
    git('worktree', 'add', '-q', '--detach', wt);
    git('-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'only here');
    const only = git('-C', wt, 'rev-parse', 'HEAD').trim();
    // Locked behind the view's back (its row still says unlocked), so `worktree remove` refuses.
    git('worktree', 'lock', wt);
    try {
      await answered('gongjubao.removeWorktree', 'Delete Worktree', { path: wt, branch: null, head: only, locked: false, prunable: null, root: root() });
      assert.ok(existsSync(wt), 'the control: git refused, the worktree is still there');
      assert.doesNotMatch(kept(), new RegExp(`^${only} refs/gongjubao/removed/`, 'm'), `a ref was left for a worktree that was not deleted: ${kept()}`);
    } finally {
      git('worktree', 'unlock', wt);
      git('worktree', 'remove', '--force', wt);
      for (const ref of kept().split('\n').filter((line) => line.startsWith(only)).map((line) => line.split(' ')[1] ?? '')) git('update-ref', '-d', ref);
    }
  });

  // GI B1 of reviewfix (git 2.56, builtin/worktree.c): `worktree remove` deletes the worktree's record even when
  // deleting its files fails part way, and exits 255. The kept ref is then all that holds the commit.
  it('keeps the ref when git fails part way and drops the worktree\'s record anyway, and says where', async () => {
    const wt = join(place, 'wt');
    git('worktree', 'add', '-q', '--detach', wt);
    mkdirSync(join(wt, 'locked'));
    writeFileSync(join(wt, 'locked', 'f'), 'f\n');
    git('-C', wt, 'add', 'locked/f');
    git('-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'only here');
    const only = git('-C', wt, 'rev-parse', 'HEAD').trim();
    chmodSync(join(wt, 'locked'), 0o555);
    try {
      const said = await answered('gongjubao.removeWorktree', 'Delete Worktree', { path: wt, branch: null, head: only, locked: false, prunable: null, root: root() });
      assert.ok(existsSync(join(wt, 'locked', 'f')), `the control: git could not delete the folder it may not write: ${JSON.stringify(said)}`);
      assert.doesNotMatch(git('worktree', 'list', '--porcelain'), new RegExp(`^worktree ${wt}$`, 'm'), 'the control: git dropped the record anyway');
      assert.match(kept(), new RegExp(`^${only} refs/gongjubao/removed/`, 'm'), `the only ref to the commit was dropped: ${JSON.stringify(said)}`);
      assert.ok(said.some((text) => text.includes('refs/gongjubao/removed/') && text.includes(wt)), JSON.stringify(said));
    } finally {
      chmodSync(join(wt, 'locked'), 0o755);
      rmSync(wt, { recursive: true, force: true });
      git('worktree', 'prune');
      for (const ref of kept().split('\n').filter((line) => line.startsWith(only)).map((line) => line.split(' ')[1] ?? '')) git('update-ref', '-d', ref);
    }
  });

  it('keeps the commit only a deleted worktree had, under refs/gongjubao, and says so', async () => {
    const wt = join(place, 'wt');
    git('worktree', 'add', '-q', '--detach', wt);
    git('-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'only here');
    const only = git('-C', wt, 'rev-parse', 'HEAD').trim();
    const said = await answered('gongjubao.removeWorktree', 'Delete Worktree', { path: wt, branch: null, head: only, locked: false, prunable: null, root: root() });
    assert.ok(!existsSync(wt), `the worktree was not deleted: ${JSON.stringify(said)}`);
    assert.match(kept(), new RegExp(`^${only} refs/gongjubao/removed/`, 'm'), 'the commit is unreachable after the delete');
    assert.ok(said.some((text) => text.includes('refs/gongjubao/removed/')), JSON.stringify(said));
    // Named by time and commit, so its age is in the name.
    assert.match(kept(), new RegExp(`^${only} refs/gongjubao/removed/\\d{13}-${only}$`, 'm'));
    for (const ref of kept().split('\n').filter((line) => line.startsWith(only)).map((line) => line.split(' ')[1] ?? '')) git('update-ref', '-d', ref);
  });
});

/** @covers REQ-BRN-021 */
describe('IT-BRN-035 — Force Checkout keeps an ignored file the target tracks', function () {
  this.timeout(30_000);
  before(hideBranches);
  beforeEach(async () => {
    await reset();
    git('checkout', '-q', '-b', 'other');
    write('cfg.local', 'from other\n');
    git('add', 'cfg.local');
    git('commit', '-q', '--no-gpg-sign', '-m', 'other tracks cfg.local');
    git('checkout', '-q', 'main');
    write('.gitignore', 'cfg.local\n');
    git('add', '.gitignore');
    git('commit', '-q', '--no-gpg-sign', '-m', 'main ignores cfg.local');
  });
  afterEach(() => {
    git('stash', 'clear');
    git('checkout', '-q', '--force', 'main');
    git('clean', '-fdxq', '--', 'cfg.local');
    git('reset', '-q', '--hard', 'HEAD~1');
    git('branch', '-D', 'other');
  });

  it('puts the ignored cfg.local in a backup before the checkout overwrites it', async () => {
    write('cfg.local', 'MY LOCAL SETTINGS\n');
    write('.gitignore', 'cfg.local\n# changed\n');
    await (await api()).repositories.rescan();
    const said: string[] = [];
    await withStubs({
      showWarningMessage: async (_text: string, ...rest: unknown[]) =>
        rest.find((item) => item === 'Force Checkout' || item === 'Discard and Check Out'),
      showInformationMessage: async (text: string) => { said.push(text); return undefined; },
      showErrorMessage: async (text: string) => { said.push(text); return undefined; },
    }, () => vscode.commands.executeCommand('gongjubao.checkoutBranch', { name: 'other', kind: 'localBranch' }));
    assert.equal(git('branch', '--show-current').trim(), 'other', JSON.stringify(said));
    const backups = git('stash', 'list', '--format=%H').split('\n').filter(Boolean);
    const kept = backups.some((sha) => {
      try { return git('show', `${sha}^3:cfg.local`) === 'MY LOCAL SETTINGS\n'; } catch { return false; }
    });
    assert.ok(kept, `the ignored cfg.local is in no backup: ${JSON.stringify(said)}`);
  });
});
