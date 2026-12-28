import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { api, closedDocument, reset, write, git, root, waitFor, quiesce, fileRows, dropBackupRefs, shownAsOnDisk, subcommandOf, hideChanges, whileUntrusted } from '../support/harness';

/**
 * The conflict commands, driven against a real conflict.
 *
 * @covers REQ-CNF-003, REQ-CNF-002, REQ-TST-054
 *
 * **Written because `REQ-TST-054`'s gate said so**, and because the probe that classified the
 * 41 remaining commands showed all four of these *resolving* when invoked on a clean
 * repository — a pass that proves nothing. A command with nothing
 * to do returns quietly, and a test that only checked it did not throw would have recorded
 * every one of them as covered while proving nothing.
 *
 * So each case makes a real conflict first, and asserts what the file on disk says afterwards.
 */
describe('IT-CNF-003 — accepting one side of a conflict', function () {
  this.timeout(120_000);

  /** A merge that leaves each of `files` conflicted, ours saying `mine` and theirs `other`. */
  const conflict = async (files: readonly string[] = ['both.txt']): Promise<void> => {
    // **`-B` and a named branch, not `-b` and `-`.** `reset()` returns the working tree and
    // HEAD to the seed commit; it does not delete branches, so the second case in this file
    // found `other` already there and `git checkout -b` failed. `-B` resets it instead, and
    // coming back by name rather than by `-` does not depend on where the last checkout was.
    const ours = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    for (const file of files) write(file, 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');

    git('checkout', '-q', '-B', 'other');
    for (const file of files) write(file, 'other\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'other');

    git('checkout', '-q', ours);
    for (const file of files) write(file, 'mine\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'mine');

    try {
      git('merge', 'other');
    } catch {
      // Conflicting is the point.
    }
    const extension = await api();
    await extension.repositories.rescan();
    await quiesce(extension.repositories);
    await waitFor(
      () => fileRows(extension.changes).some((row) => row.entry?.status === 'conflicted'),
      'the conflicted row', 30_000);
  };

  const contents = (): string => readFileSync(join(root(), 'both.txt'), 'utf8');
  const conflicted = async (): Promise<unknown> =>
    fileRows((await api()).changes).find((row) => row.entry?.status === 'conflicted');

  beforeEach(async () => {
    await reset();
    await hideChanges();
  });
  // Taking a side and Keep Deleted keep copies under refs/gongjubao/backup/; left, a later count finds them.
  afterEach(dropBackupRefs);

  /**
   * **The branch has to go, because `reset()` will not take it.**
   *
   * `reset()` returns the working tree and HEAD to the seed commit; branches are refs and it
   * leaves them alone. Left behind, `other` is an unmerged branch that later suites can see —
   * `IT-BRN-030` asserts what `git branch --no-merged` names and started failing on a branch
   * it had never created. Two suites in this batch have now leaked state that `reset()` is
   * not designed to clear, which is worth knowing about it rather than about them.
   */
  after(() => {
    try {
      git('branch', '-D', 'other');
    } catch {
      // Never created, because every case in this file failed before it got that far.
    }
  });

  it('the control: a clean repository has no conflict, so these commands do nothing', async () => {
    // **The reason every case below builds a merge.** Invoked on a clean repository all four
    // of these resolve without complaint, so "it did not throw" is worth nothing as evidence.
    const extension = await api();
    await vscode.commands.executeCommand('gongjubao.acceptYours');
    await vscode.commands.executeCommand('gongjubao.acceptTheirs');
    await vscode.commands.executeCommand('gongjubao.resolveConflicts');
    assert.deepEqual(fileRows(extension.changes).map((row) => row.entry?.path), []);
  });

  it('accept ours keeps our side and resolves the file', async () => {
    await conflict();
    assert.match(contents(), /<<<<<<</, 'the control: the file really is conflicted on disk');

    await vscode.commands.executeCommand('gongjubao.acceptYours', await conflicted());
    await waitFor(() => !contents().includes('<<<<<<<'), 'the markers to go');

    assert.equal(contents(), 'mine\n');
    // Resolved means *staged*, which is what `git merge --continue` will accept. A file whose
    // markers are gone but whose index entry is still unmerged is not resolved.
    assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), '');
  });

  it('accept theirs takes the other side instead', async () => {
    // The control that makes the case above mean something: the same gesture on the other
    // command must produce the *other* content, or both could be writing whatever was there.
    await conflict();
    await vscode.commands.executeCommand('gongjubao.acceptTheirs', await conflicted());
    await waitFor(() => !contents().includes('<<<<<<<'), 'the markers to go');

    assert.equal(contents(), 'other\n');
    assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), '');
  });

  it('accepts theirs on five selected files at once, staging all five (REQ-CNF-003\'s acceptance)', async () => {
    const files = ['c1.txt', 'c2.txt', 'c3.txt', 'c4.txt', 'c5.txt'];
    await conflict(files);
    const extension = await api();
    await waitFor(() => fileRows(extension.changes).filter((row) => row.entry?.status === 'conflicted').length === 5, 'five conflicted rows');
    const rows = fileRows(extension.changes).filter((row) => row.entry?.status === 'conflicted');
    // As VS Code calls a tree command on a multi-selection: the clicked row, then every selected one.
    await vscode.commands.executeCommand('gongjubao.acceptTheirs', rows[0], rows);
    await waitFor(() => git('diff', '--name-only', '--diff-filter=U').trim() === '', 'all five resolved');
    for (const file of files) assert.equal(readFileSync(join(root(), file), 'utf8'), 'other\n', file);
    assert.deepEqual(git('diff', '--cached', '--name-only').trim().split('\n').sort(), files, 'all five staged');
  });

  /** Answer warnings with `answer`, recording each question. */
  async function asking(answer: string | undefined, work: () => Thenable<unknown>): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, info: window.showInformationMessage };
    const asked: string[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => { asked.push(text); return rest.find((item) => item === answer); };
    window.showInformationMessage = async (text: string) => { asked.push(`info: ${text}`); return undefined; };
    try {
      await work();
    } finally {
      Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info });
    }
    return asked;
  }
  const backupRefs = (): string => git('for-each-ref', '--format=%(refname)', 'refs/gongjubao/backup/').trim();
  const inObjectStore = (text: string): boolean => {
    const id = execFileSync('git', ['hash-object', '--stdin'], { cwd: root(), input: text, encoding: 'utf8' }).trim();
    try { git('cat-file', '-e', id); return true; } catch { return false; }
  };

  it('asks before taking a side over a hand-edited conflict, and keeps a copy', async () => {
    // Against the refs present before it runs: another case's backup refs are not this one's.
    const before = new Set(backupRefs().split('\n').filter(Boolean));
    const made = (): string[] => backupRefs().split('\n').filter((ref) => ref !== '' && !before.has(ref));
    await conflict();
    const row = await conflicted();
    // The control: the file as git wrote it is taken without a question.
    const manual = 'mine\nother\nhand-merged line the user typed\n';
    write('both.txt', manual);
    const declined = await asking(undefined, () => vscode.commands.executeCommand('gongjubao.acceptTheirs', row));
    assert.match(declined.join(' '), /changes made after the conflict.*both\.txt/, `asked, naming the file: ${JSON.stringify(declined)}`);
    assert.equal(contents(), manual, 'declined: the hand edit is untouched');
    assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'both.txt', 'and still unmerged');
    // Declined, no copy and no ref is left behind (before, both were made before the question).
    assert.equal(inObjectStore(manual), false, 'declined: no copy was written');
    assert.deepEqual(made(), [], 'declined: no backup ref');
    await asking('Replace', () => vscode.commands.executeCommand('gongjubao.acceptTheirs', row));
    assert.equal(contents(), 'other\n', 'confirmed: theirs');
    assert.ok(inObjectStore(manual), 'confirmed: a copy of the hand edit is in git\'s object store');
    assert.equal(made().length, 1, 'held by one backup ref');
    assert.match(made()[0] ?? '', /^refs\/gongjubao\/backup\/\d{13}-\d+$/, 'a dated one');
    for (const ref of made()) git('update-ref', '-d', ref);
  });

  it('takes no side in an untrusted workspace, and asks nothing about a file edited by hand', async () => {
    await conflict();
    write('both.txt', 'edited by hand\n');
    const row = await conflicted();
    for (const [command, title] of [['acceptYours', 'Accept Yours'], ['acceptTheirs', 'Accept Theirs'], ['keepModified', 'Keep Modified'], ['keepDeleted', 'Keep Deleted']]) {
      const said = await asking('Replace', () => whileUntrusted(async () => { await vscode.commands.executeCommand(`gongjubao.${command}`, row); }));
      assert.equal(said.length, 1, JSON.stringify(said));
      assert.ok(said[0]?.includes(`${title} does not run in an untrusted workspace.`), said[0]);
    }
    assert.equal(contents(), 'edited by hand\n');
    assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), 'both.txt', 'still conflicted');
  });

  it('takes a side without a question when the file is as git wrote it (the control)', async () => {
    await conflict();
    const asked = await asking(undefined, async () => vscode.commands.executeCommand('gongjubao.acceptYours', await conflicted()));
    assert.deepEqual(asked.filter((text) => !text.startsWith('info:')), [], 'nothing asked');
    assert.equal(contents(), 'mine\n');
  });

  it('leaves a stale row\'s file alone once it was resolved elsewhere', async () => {
    await conflict();
    const row = await conflicted();
    write('both.txt', 'resolved by hand\n');
    git('add', 'both.txt');
    write('both.txt', 'resolved by hand\nplus unstaged work\n');
    const said = await asking(undefined, () => vscode.commands.executeCommand('gongjubao.acceptYours', row));
    assert.equal(contents(), 'resolved by hand\nplus unstaged work\n', 'the unstaged work is untouched');
    assert.equal(git('show', ':both.txt'), 'resolved by hand\n', 'the staged resolution is untouched');
    assert.match(said.join(' '), /1 file is no longer conflicted/);
  });

  it('takes a side without a question over a CRLF checkout as git wrote it', async () => {
    git('config', 'core.autocrlf', 'true');
    try {
      await conflict();
      assert.match(contents(), /\r\n/, 'the control: the conflicted file has CRLF on disk');
      const asked = await asking(undefined, async () => vscode.commands.executeCommand('gongjubao.acceptYours', await conflicted()));
      assert.deepEqual(asked.filter((text) => !text.startsWith('info:')), [], 'nothing asked');
      assert.equal(git('diff', '--name-only', '--diff-filter=U').trim(), '', 'resolved');
    } finally {
      git('config', '--unset', 'core.autocrlf');
    }
  });

  it('takes a side without a question over a conflict-marker-size=10 file as git wrote it', async () => {
    // Measured on git 2.56: `git merge` writes 10-character markers there, and `merge-file` 7 unless given the size,
    // so the untouched file read as changed after the conflict.
    const attributes = git('rev-parse', '--path-format=absolute', '--git-path', 'info/attributes').trim();
    mkdirSync(dirname(attributes), { recursive: true });
    writeFileSync(attributes, 'both.txt conflict-marker-size=10\n');
    try {
      await conflict();
      assert.match(contents(), /^<{10} /m, 'the control: git wrote 10-character markers');
      const asked = await asking(undefined, async () => vscode.commands.executeCommand('gongjubao.acceptYours', await conflicted()));
      assert.deepEqual(asked.filter((text) => !text.startsWith('info:')), [], 'nothing asked');
      assert.equal(contents(), 'mine\n');
    } finally {
      rmSync(attributes, { force: true });
    }
  });

  it('asks before Keep Deleted removes a hand-edited file, and keeps a copy', async () => {
    const ours = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    write('ud.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-B', 'other');
    git('rm', '-q', 'ud.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'they delete');
    git('checkout', '-q', ours);
    write('ud.txt', 'OURS\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'we modify');
    try { git('merge', 'other'); } catch { /* the conflict */ }
    const manual = 'OURS\nmanual fix after the conflict\n';
    write('ud.txt', manual);
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.path === 'ud.txt' && row.entry?.status === 'conflicted'), 'the UD row');
    const row = fileRows(extension.changes).find((each) => each.entry?.path === 'ud.txt');
    const asked = await asking('Replace', () => vscode.commands.executeCommand('gongjubao.acceptTheirs', row));
    assert.match(asked.join(' '), /ud\.txt/, 'the question names it');
    assert.equal(existsSync(join(root(), 'ud.txt')), false, 'confirmed: deleted');
    assert.ok(inObjectStore(manual), 'and the hand edit is recoverable');
    // Its ref goes, as the hand-edited case's does: a later case that counts backup refs counts only its own.
    for (const ref of backupRefs().split('\n').filter(Boolean)) git('update-ref', '-d', ref);
  });

  it('accepts theirs on a submodule pointer conflict by its id', async function () {
    this.timeout(120_000);
    const sub = join(root(), '..', `sub-${Date.now()}`);
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
    const at = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
    execFileSync('git', ['init', '-q', sub], { env });
    const commitIn = (text: string) => {
      execFileSync('sh', ['-c', `printf '%s' "$1" > s`, 'sh', text], { cwd: sub });
      at(sub, 'add', 's');
      at(sub, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', text);
      return at(sub, 'rev-parse', 'HEAD').trim();
    };
    // Two tips that diverge from s1: one an ancestor of the other would merge by fast-forward.
    const s1 = commitIn('1');
    const s2 = commitIn('2');
    at(sub, 'checkout', '-q', s1);
    const s3 = commitIn('3');
    const ours = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'subm');
    git('-C', 'subm', 'checkout', '-q', s1);
    git('add', 'subm');
    git('commit', '-q', '--no-gpg-sign', '-m', 'subm@1');
    git('checkout', '-q', '-B', 'other');
    git('-C', 'subm', 'checkout', '-q', s3);
    git('add', 'subm');
    git('commit', '-q', '--no-gpg-sign', '-m', 'subm@3');
    git('checkout', '-q', ours);
    git('-C', 'subm', 'checkout', '-q', s2);
    git('add', 'subm');
    git('commit', '-q', '--no-gpg-sign', '-m', 'subm@2');
    try { git('merge', 'other'); } catch { /* the conflict */ }
    try {
      const extension = await api();
      await extension.repositories.rescan();
      await waitFor(() => git('ls-files', '-u', '--', 'subm').trim() !== '', 'the pointer conflict');
      await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.path === 'subm'), 'the subm row');
      const row = fileRows(extension.changes).find((each) => each.entry?.path === 'subm');
      await asking('Replace', () => vscode.commands.executeCommand('gongjubao.acceptTheirs', row));
      assert.equal(git('ls-files', '-s', '--', 'subm').trim().split(/\s+/)[1], s3, 'theirs is staged, not ours');
    } finally {
      try { git('merge', '--abort'); } catch { /* resolved */ }
      try { git('rm', '-q', '-f', '--cached', 'subm'); } catch { /* gone */ }
      execFileSync('rm', ['-rf', join(root(), 'subm'), join(root(), '.gitmodules'), sub]);
    }
  });

  it('asks before it deletes a submodule that has work, and keeps the submodule on Cancel', async function () {
    this.timeout(120_000);
    const sub = join(root(), '..', `kept-${Date.now()}`);
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
    const at = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
    at(root(), 'init', '-q', sub);
    writeFileSync(join(sub, '.gitignore'), 'local.env\n');
    for (const text of ['1', '2']) {
      writeFileSync(join(sub, 's'), `${text}\n`);
      at(sub, 'add', '-A');
      at(sub, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', text);
    }
    const inside = (name: string) => join(root(), 'kept', name);
    const accept = async (answer: string | undefined, first = () => undefined as void) => {
      const extension = await api();
      await extension.repositories.rescan();
      await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.path === 'kept' && row.entry.status === 'conflicted'), 'the row of the submodule');
      const row = fileRows(extension.changes).find((each) => each.entry?.path === 'kept');
      first();
      return asking(answer, () => vscode.commands.executeCommand('gongjubao.acceptTheirs', row));
    };
    const ours = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    const start = git('rev-parse', 'HEAD').trim();
    git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'kept');
    try {
      git('-C', 'kept', 'checkout', '-q', 'HEAD~1');
      git('add', 'kept');
      git('commit', '-q', '--no-gpg-sign', '-m', 'kept@1');
      git('checkout', '-q', '-B', 'other');
      git('rm', '-q', '--cached', 'kept');
      git('commit', '-q', '--no-gpg-sign', '-m', 'no kept');
      git('checkout', '-q', '-f', ours);
      git('-C', 'kept', 'checkout', '-q', '-');
      git('add', 'kept');
      git('commit', '-q', '--no-gpg-sign', '-m', 'kept@2');
      const conflict = () => { try { git('merge', 'other'); } catch { /* the conflict */ } };
      conflict();
      assert.match(git('ls-files', '-u', '--', 'kept'), /^160000 .* 2\t/m, 'the control: a pointer conflict');

      writeFileSync(inside('s'), 'edited\n');
      writeFileSync(inside('new.txt'), 'new\n');
      writeFileSync(inside('local.env'), 'mine\n');
      const asked = await accept(undefined);
      assert.equal(asked.length, 1, JSON.stringify(asked));
      assert.match(asked[0] ?? '', /deletes a folder with all that is in it/);
      assert.equal(readFileSync(inside('s'), 'utf8'), 'edited\n', 'Cancel keeps the files');
      assert.notEqual(git('ls-files', '-u', '--', 'kept').trim(), '', 'and the conflict');

      // A repository that git cannot read: nothing is asked and nothing is deleted.
      const pointer = readFileSync(inside('.git'), 'utf8');
      // After the row is there: the status of the outer repository fails too, while the submodule is unreadable.
      const window = vscode.window as unknown as Record<string, unknown>;
      const error = window.showErrorMessage;
      const errors: string[] = [];
      window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
      const refused = await accept('Delete', () => writeFileSync(inside('.git'), 'gitdir: /nowhere\n'));
      window.showErrorMessage = error;
      writeFileSync(inside('.git'), pointer);
      assert.match(errors.join('\n'), /^The submodule kept could not be read/);
      assert.deepEqual(refused, [], JSON.stringify(refused));
      assert.equal(readFileSync(inside('new.txt'), 'utf8'), 'new\n');

      // An edit while the question is open, of a file that was already changed: nothing is deleted.
      const window2 = vscode.window as unknown as Record<string, unknown>;
      const warn = window2.showWarningMessage;
      const heard: string[] = [];
      const extension = await api();
      await extension.repositories.rescan();
      await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.path === 'kept'), 'the row again');
      window2.showWarningMessage = async (text: string, ...rest: unknown[]) => {
        heard.push(text);
        if (heard.length === 1) writeFileSync(inside('new.txt'), 'edited meanwhile\n');
        return rest.find((item) => item === 'Delete');
      };
      try {
        await vscode.commands.executeCommand('gongjubao.acceptTheirs', fileRows(extension.changes).find((each) => each.entry?.path === 'kept'));
      } finally {
        window2.showWarningMessage = warn;
      }
      assert.equal(existsSync(inside('new.txt')) && readFileSync(inside('new.txt'), 'utf8'), 'edited meanwhile\n', JSON.stringify(heard));
      assert.match(heard[1] ?? '', /changed while the question was open/);

      // The answer Delete, then a submodule without work: the control, with no question.
      assert.equal((await accept('Delete')).length, 1);
      assert.equal(existsSync(inside('s')), false, 'deleted once said');
      git('merge', '--abort');
      git('submodule', '--quiet', 'update', '--init');
      conflict();
      assert.deepEqual(await accept(undefined), []);
      assert.equal(existsSync(inside('s')), false);
    } finally {
      try { git('merge', '--abort'); } catch { /* resolved */ }
      git('reset', '-q', '--hard', start);
      rmSync(join(root(), 'kept'), { recursive: true, force: true });
      rmSync(join(root(), '.git', 'modules', 'kept'), { recursive: true, force: true });
      try { git('config', '--remove-section', 'submodule.kept'); } catch { /* not there */ }
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it('asks before a file takes the place of a repository, and says that its commits go too', async () => {
    const at = (...args: string[]) => execFileSync('git', args, { cwd: join(root(), 'place'), encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
    mkdirSync(join(root(), 'place'));
    try {
      at('init', '-q');
      writeFileSync(join(root(), 'place', 'own.txt'), 'own\n');
      at('add', 'own.txt');
      at('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', 'on no remote');
      const commit = at('rev-parse', 'HEAD').trim();
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root(), input: 'a file\n', encoding: 'utf8' }).trim();
      execFileSync('git', ['update-index', '--index-info'], { cwd: root(), input: `160000 ${commit} 1\tplace\n160000 ${commit} 2\tplace\n100644 ${blob} 3\tplace\n` });
      const extension = await api();
      await extension.repositories.rescan();
      await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.path === 'place'), 'the row');
      const row = fileRows(extension.changes).find((each) => each.entry?.path === 'place');
      const window = vscode.window as unknown as Record<string, unknown>;
      const warn = window.showWarningMessage;
      const heard: string[] = [];
      window.showWarningMessage = async (text: string, options?: { detail?: string }) => { heard.push(`${text}\n${options?.detail ?? ''}`); return undefined; };
      try {
        await vscode.commands.executeCommand('gongjubao.acceptTheirs', row);
      } finally {
        window.showWarningMessage = warn;
      }
      assert.equal(at('log', '-1', '--format=%s').trim(), 'on no remote', 'the repository is there');
      assert.equal(heard.length, 1, JSON.stringify(heard));
      assert.match(heard[0] ?? '', /1 commit on no remote[^]*so are the commits and the stashes/);
      assert.equal((await asking('Delete', () => vscode.commands.executeCommand('gongjubao.acceptTheirs', row))).length, 1);
      assert.equal(readFileSync(join(root(), 'place'), 'utf8'), 'a file\n', 'taken once said');
    } finally {
      git('reset', '-q', '--', 'place');
      rmSync(join(root(), 'place'), { recursive: true, force: true });
    }
  });

  it('sees an edit deeper in the folder, refuses with a clone inside, and says that a repository without work goes', async () => {
    const place = (...names: string[]) => join(root(), 'place', ...names);
    const at = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
    /** A repository whose one commit is on a remote: nothing in it is work. */
    const repository = (cwd: string) => {
      mkdirSync(cwd, { recursive: true });
      at(cwd, 'init', '-q');
      writeFileSync(join(cwd, 'own.txt'), 'own\n');
      at(cwd, 'add', 'own.txt');
      at(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', 'pushed');
      at(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    };
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root(), input: 'a file\n', encoding: 'utf8' }).trim();
    const pointer = git('rev-parse', 'HEAD').trim();
    /** Accept Theirs, which has a file at `place`. `during`: runs while the question is open, which is answered with Delete. `first`: runs when the row is there. */
    const accept = async (during?: () => void, first = () => undefined as void): Promise<{ asked: string[]; errors: string[] }> => {
      execFileSync('git', ['update-index', '--index-info'], { cwd: root(), input: `0 ${'0'.repeat(pointer.length)}\tplace\n160000 ${pointer} 1\tplace\n160000 ${pointer} 2\tplace\n100644 ${blob} 3\tplace\n` });
      const extension = await api();
      await extension.repositories.rescan();
      await waitFor(() => fileRows(extension.changes).some((row) => row.entry?.path === 'place'), 'the row');
      const row = fileRows(extension.changes).find((each) => each.entry?.path === 'place');
      first();
      const window = vscode.window as unknown as Record<string, unknown>;
      const { showWarningMessage, showErrorMessage } = window;
      const asked: string[] = [];
      const errors: string[] = [];
      window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
      window.showWarningMessage = async (text: string, options?: { detail?: string }, ...rest: unknown[]) => {
        asked.push(`${text}\n${options?.detail ?? ''}`);
        if (asked.length > 1) return undefined;
        during?.();
        return during && rest.find((item) => item === 'Delete');
      };
      try {
        await vscode.commands.executeCommand('gongjubao.acceptTheirs', row);
      } finally {
        Object.assign(window, { showWarningMessage, showErrorMessage });
      }
      return { asked, errors };
    };
    try {
      // No `.git`: git says nothing about the files.
      mkdirSync(place('sub'), { recursive: true });
      writeFileSync(place('sub', 'x'), 'x\n');
      const edited = await accept(() => writeFileSync(place('sub', 'x'), 'edited meanwhile\n'));
      assert.equal(existsSync(place('sub', 'x')) && readFileSync(place('sub', 'x'), 'utf8'), 'edited meanwhile\n', JSON.stringify(edited));
      assert.match(edited.asked[1] ?? '', /changed while the question was open/);

      // A clone inside, in such a folder and in a repository.
      for (const outer of [false, true]) {
        rmSync(place(), { recursive: true, force: true });
        if (outer) repository(place());
        // After the row is there: the view has none for a folder that is not a repository and has one inside.
        const refused = await accept(() => undefined, () => repository(place('deep', 'clone')));
        assert.ok(existsSync(place('deep', 'clone', '.git')), `the clone is there: ${JSON.stringify(refused)}`);
        assert.deepEqual(refused.asked, []);
        assert.match(refused.errors.join('\n'), /^place would be deleted with the git repository place\/deep\/clone,/);
      }

      rmSync(place(), { recursive: true, force: true });
      repository(place());
      const own = await accept();
      assert.ok(existsSync(place('.git')), 'the repository is there');
      assert.equal(own.asked.length, 1, JSON.stringify(own));
      assert.match(own.asked[0] ?? '', /so are the commits and the stashes of a repository that is in the folder itself/);
      await accept(() => undefined);
      assert.equal(readFileSync(place(), 'utf8'), 'a file\n', 'taken once said');
    } finally {
      git('reset', '-q', '--', 'place');
      rmSync(place(), { recursive: true, force: true });
    }
  });

  it('filters the tree down to the conflicted files, and back', async () => {
    await conflict();
    write('unrelated.txt', 'not conflicted\n');
    const extension = await api();
    await waitFor(() => fileRows(extension.changes).length >= 2, 'both rows');

    await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    await waitFor(
      () => fileRows(extension.changes).every((row) => row.entry?.status === 'conflicted'),
      'only conflicts');
    assert.deepEqual(fileRows(extension.changes).map((row) => row.entry?.path), ['both.txt']);

    // A filter that cannot be turned off is a filter that looks like data loss.
    await vscode.commands.executeCommand('gongjubao.filterByConflicted');
    await waitFor(() => fileRows(extension.changes).length >= 2, 'the other rows to come back');
  });
});

/** A cherry-pick that stops on `pick.txt`, ours `mine` and the picked commit's `theirs`. */
async function stoppedCherryPick(): Promise<void> {
  const ours = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  write('pick.txt', 'base\n');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'base');
  git('checkout', '-q', '-B', 'picked');
  write('pick.txt', 'theirs\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'the picked commit');
  git('checkout', '-q', ours);
  write('pick.txt', 'mine\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'mine');
  try {
    git('cherry-pick', 'picked');
  } catch {
    // Stopping is the point.
  }
  await (await api()).repositories.rescan();
  await waitFor(() => git('status', '--porcelain', '--', 'pick.txt').startsWith('UU'), 'pick.txt to be unmerged');
}

const midCherryPick = (): boolean => {
  try {
    git('rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD');
    return true;
  } catch {
    return false;
  }
};

/**
 * IT-CNF-031 — Continue runs only when nothing is left unresolved, against a real cherry-pick.
 *
 * @covers REQ-CNF-031
 *
 * Measured first (git 2.56): `cherry-pick --continue` and `rebase --continue` open no editor
 * when stdin is not a terminal, so the command cannot hang on one.
 */
describe('IT-CNF-031 — Continue, against a real conflict', function () {
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const warn = window.showWarningMessage;
  afterEach(async () => {
    window.showWarningMessage = warn;
    try {
      git('cherry-pick', '--abort');
    } catch {
      // Nothing in progress.
    }
    await reset();
    // `reset()` keeps branches, and IT-BRN-030 lists the unmerged ones.
    try {
      git('branch', '-D', 'picked');
    } catch {
      // This case never reached `stoppedCherryPick`.
    }
  });

  it('refuses while a file is unresolved, naming the count', async () => {
    await reset();
    await stoppedCherryPick();
    const said: string[] = [];
    window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
    await vscode.commands.executeCommand('gongjubao.continueOperation');
    assert.ok(midCherryPick(), 'the cherry-pick is still in progress');
    assert.match(said.join('\n'), /is unavailable: 1 unresolved file/);
  });

  it('finishes the cherry-pick once the file is resolved', async () => {
    await reset();
    await stoppedCherryPick();
    write('pick.txt', 'resolved\n');
    git('add', 'pick.txt');
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.continueOperation');
    assert.equal(midCherryPick(), false, 'CHERRY_PICK_HEAD is gone');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'the picked commit');
    assert.equal(readFileSync(join(root(), 'pick.txt'), 'utf8'), 'resolved\n');
  });
});

/**
 * IT-CNF-021 — one set of conflict lenses per block, and their action resolves the block.
 *
 * @covers REQ-CNF-021
 *
 * With VS Code's own `merge-conflict` lenses on (its default) this extension contributes
 * none; with them off it contributes Accept Yours, Accept Theirs, Accept Both and the
 * merge view, and running a lens's own command takes that side.
 */
describe('IT-CNF-021 — the conflict lenses, and Resolve Chunk', function () {
  this.timeout(60_000);

  const setting = () => vscode.workspace.getConfiguration('merge-conflict');
  afterEach(async () => {
    await setting().update('codeLens.enabled', undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    try {
      git('cherry-pick', '--abort');
    } catch {
      // Nothing in progress.
    }
    await reset();
    // `reset()` keeps branches, and IT-BRN-030 lists the unmerged ones.
    try {
      git('branch', '-D', 'picked');
    } catch {
      // This case never reached `stoppedCherryPick`.
    }
  });

  const ours = async (uri: vscode.Uri) =>
    ((await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', uri)) ?? [])
      .filter((lens) => lens.command?.command.startsWith('gongjubao.'));

  it('stands down while the built-in lenses are on', async () => {
    await reset();
    await stoppedCherryPick();
    const uri = vscode.Uri.file(join(root(), 'pick.txt'));
    await shownAsOnDisk(uri);
    assert.deepEqual(await ours(uri), []);
  });

  it('offers one set when they are off, and Accept Theirs takes the picked side', async () => {
    await reset();
    await stoppedCherryPick();
    await setting().update('codeLens.enabled', false, vscode.ConfigurationTarget.Global);
    const uri = vscode.Uri.file(join(root(), 'pick.txt'));
    const editor = await shownAsOnDisk(uri);
    let lenses: vscode.CodeLens[] = [];
    await waitFor(async () => (lenses = await ours(uri)).length > 0, 'the lenses');
    assert.deepEqual(lenses.map((lens) => lens.command?.title),
      ['Accept Yours', 'Accept Theirs', 'Accept Both', 'Open in Merge View']);

    // The control first: an action that is not a resolution changes nothing and does not throw.
    const incoming = lenses.find((lens) => lens.command?.title === 'Accept Theirs')!.command!;
    assert.equal(incoming.command, 'gongjubao.resolveChunk');
    await vscode.commands.executeCommand(incoming.command, incoming.arguments![0], incoming.arguments![1], 'bogus');
    assert.match(editor.document.getText(), /^<<<<<<< /m);

    // Untrusted, the lens stays and changes nothing.
    await whileUntrusted(async () => { await vscode.commands.executeCommand(incoming.command, ...(incoming.arguments ?? [])); });
    assert.match(editor.document.getText(), /^<<<<<<< /m);

    const drawnFor = incoming.arguments![3];
    await vscode.commands.executeCommand(incoming.command, ...(incoming.arguments ?? []));
    // A lens drawn for an earlier version is refused; the message says so should it happen.
    assert.equal(editor.document.getText(), 'theirs\n', `lens version ${String(drawnFor)}, document version ${editor.document.version}`);
  });

  it('offers the lenses on a conflict-marker-size=10 file, and Accept Theirs takes the picked side', async () => {
    // Measured on git 2.56: the cherry-pick writes 10-character markers there, which a 7-character reading finds none of.
    const attributes = git('rev-parse', '--path-format=absolute', '--git-path', 'info/attributes').trim();
    mkdirSync(dirname(attributes), { recursive: true });
    writeFileSync(attributes, 'pick.txt conflict-marker-size=10\n');
    try {
      await reset();
      await stoppedCherryPick();
      await setting().update('codeLens.enabled', false, vscode.ConfigurationTarget.Global);
      const uri = vscode.Uri.file(join(root(), 'pick.txt'));
      const editor = await shownAsOnDisk(uri);
      assert.match(editor.document.getText(), /^<{10} /m, 'the control: git wrote 10-character markers');
      let lenses: vscode.CodeLens[] = [];
      await waitFor(async () => (lenses = await ours(uri)).length > 0, 'the lenses');
      assert.deepEqual(lenses.map((lens) => lens.command?.title),
        ['Accept Yours', 'Accept Theirs', 'Accept Both', 'Open in Merge View']);
      const incoming = lenses.find((lens) => lens.command?.title === 'Accept Theirs')!.command!;
      await vscode.commands.executeCommand(incoming.command, ...(incoming.arguments ?? []));
      assert.equal(editor.document.getText(), 'theirs\n');
    } finally {
      rmSync(attributes, { force: true });
    }
  });

  it('refuses a lens drawn before the text changed, rather than resolving the block now on its line', async () => {
    await reset();
    await stoppedCherryPick();
    await setting().update('codeLens.enabled', false, vscode.ConfigurationTarget.Global);
    const uri = vscode.Uri.file(join(root(), 'pick.txt'));
    const editor = await shownAsOnDisk(uri);
    let lenses: vscode.CodeLens[] = [];
    await waitFor(async () => (lenses = await ours(uri)).length > 0, 'the lenses');
    const stale = lenses.find((lens) => lens.command?.title === 'Accept Theirs')!.command!;
    // Another block, starting on the same line, replaces the one the lens was drawn for.
    const start = stale.arguments![1] as number;
    const other = `${'\n'.repeat(start)}<<<<<<< HEAD\nother ours\n=======\nother theirs\n>>>>>>> x\n`;
    const whole = new vscode.Range(0, 0, editor.document.lineCount, 0);
    assert.ok(await editor.edit((builder) => builder.replace(whole, other)));
    await vscode.commands.executeCommand(stale.command, ...(stale.arguments ?? []));
    assert.equal(editor.document.getText(), other);
  });

  // A document VS Code closed (`closedDocument`) keeps its old text and version: the block it shows on line 0 is on
  // line 2 of the file now. Resolve Chunk reads the open document, which has no block on line 0, and changes nothing.
  it('does not resolve a block of a document VS Code closed, on the lines the file has now', async () => {
    await reset();
    const block = '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> x\n';
    write('closed.txt', block);
    const uri = vscode.Uri.file(join(root(), 'closed.txt'));
    const closed = await closedDocument(uri);
    write('closed.txt', `kept 1\nkept 2\n${block}`);
    const extension = await api();
    const seams = extension.sideBySide.documents as { open(uri: vscode.Uri): Thenable<vscode.TextDocument> };
    const open = seams.open;
    seams.open = async (each: vscode.Uri) => (each.fsPath === uri.fsPath ? closed : open(each));
    try {
      await vscode.commands.executeCommand('gongjubao.resolveChunk', uri, 0, 'theirs', closed.version);
    } finally {
      seams.open = open;
    }
    const document = vscode.workspace.textDocuments.find((each) => each.uri.fsPath === uri.fsPath);
    assert.ok(!document?.isDirty, `the file's lines were changed: ${JSON.stringify(document?.getText())}`);
    assert.equal(readFileSync(uri.fsPath, 'utf8'), `kept 1\nkept 2\n${block}`);
  });
});

/**
 * The decorations and lenses of an ordinary editor, while the user types.
 *
 * @covers REQ-CNF-020
 */
describe('IT-CNF-020 — conflict decorations while typing', function () {
  this.timeout(60_000);

  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    rmSync(join(root(), '.gitattributes'), { force: true });
  });

  it('asks git for a file\'s marker size once, not on every keystroke, and again after .gitattributes changes', async () => {
    // A line that starts `<< EOF` passes `mayHaveMarkers`; without the cache every keystroke in such a file ran `git check-attr`.
    await reset();
    write('heredoc.sh', 'cat \\\n<< EOF\nhello\nEOF\n');
    const extension = await api();
    let runs = 0;
    const watching = extension.repositories.git.observe((record) => {
      if (subcommandOf(record.args) === 'check-attr' && record.args.includes('heredoc.sh')) runs += 1;
    });
    try {
      const editor = await shownAsOnDisk(vscode.Uri.file(join(root(), 'heredoc.sh')));
      await waitFor(() => runs > 0, 'the control: the lookup when the editor opens');
      const first = runs;
      for (let n = 0; n < 5; n += 1) {
        assert.ok(await editor.edit((builder) => builder.insert(new vscode.Position(2, 0), 'x')));
      }
      await quiesce(extension.repositories);
      assert.equal(runs - first, 0, `${runs - first} check-attr runs for 5 keystrokes`);
      write('.gitattributes', '*.sh conflict-marker-size=9\n');
      await waitFor(() => runs > first, 'a lookup after .gitattributes changed');
    } finally {
      watching.dispose();
    }
  });
});
