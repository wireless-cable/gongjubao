import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, reset, write, git, root, waitFor } from '../support/harness';
import { sweepKeptRefs } from '../../../src/conflicts/operations';
import { GitExecutor } from '../../../src/git/executor';

/** Whether a ref exists, through git: a reftable repository keeps CHERRY_PICK_HEAD as a ref, not a file (REQ-GIT-050). */
const hasRef = (name: string): boolean => {
  try { git('rev-parse', '--verify', '--quiet', '--end-of-options', name); return true; } catch { return false; }
};

/**
 * IT-GIT-013 — Abort and Skip say what they discard and keep a copy; a sequence between picks is
 * still an operation in progress.
 *
 * @covers REQ-GIT-013
 *
 * Every outcome is read from outside: `.git` markers, `git rev-parse`, the file on disk, and the
 * object store (`cat-file -e` of the hand edit's blob id).
 */
describe('IT-GIT-013 — in-progress operations: Abort and Skip ask first, and N1', function () {
  this.timeout(120_000);

  const gitDir = (): string => git('rev-parse', '--absolute-git-dir').trim();
  const inObjectStore = (text: string): boolean => {
    const id = execFileSync('git', ['hash-object', '--stdin'], { cwd: root(), input: text, encoding: 'utf8' }).trim();
    try { git('cat-file', '-e', id); return true; } catch { return false; }
  };
  const commitFile = (path: string, text: string, subject: string): string => {
    write(path, text);
    git('add', '--', path);
    git('commit', '-q', '--no-gpg-sign', '-m', subject);
    return git('rev-parse', 'HEAD').trim();
  };

  /** Run Show Operation Actions, pick `action`, answer the question with `answer`; the questions asked. */
  const errors: string[] = [];
  async function operation(action: string, answer: string | undefined, command = 'gongjubao.showOperationActions'): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, error: window.showErrorMessage };
    const asked: string[] = [];
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    window.showQuickPick = async (items: readonly { action?: string }[]) => (await items).find((item) => item.action === action);
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      const options = rest.find((item) => typeof item === 'object' && item !== null) as { detail?: string } | undefined;
      asked.push(`${text}\n${options?.detail ?? ''}`);
      return answer === undefined ? undefined : rest.find((item) => item === answer);
    };
    try {
      const extension = await api();
      await extension.repositories.rescan();
      await vscode.commands.executeCommand(command);
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showErrorMessage: saved.error });
    }
    return asked;
  }

  let start = '';
  beforeEach(async () => {
    errors.length = 0;
    start = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    await reset();
  });
  afterEach(() => {
    for (const args of [['merge', '--abort'], ['cherry-pick', '--abort'], ['revert', '--abort'], ['rebase', '--abort'], ['checkout', '-q', start], ['branch', '-D', 'side']]) {
      try { git(...args); } catch { /* not in progress */ }
    }
  });

  it('asks before Abort Merge discards a hand resolution, and keeps a copy', async () => {
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    commitFile('both.txt', 'base\n', 'base');
    git('checkout', '-q', '-B', 'side');
    commitFile('both.txt', 'theirs\n', 'theirs');
    git('checkout', '-q', main);
    commitFile('both.txt', 'ours\n', 'ours');
    commitFile('unrelated.txt', 'tracked\n', 'unrelated');
    try { git('merge', 'side'); } catch { /* the conflict */ }
    const resolution = 'ours\ntheirs\nresolved by hand\n';
    write('both.txt', resolution);
    git('add', 'both.txt');
    // Review 3: a dirty file the merge did not touch is kept by git, so it is not named.
    write('unrelated.txt', 'edited, not part of the merge\n');

    const declined = await operation('abort', undefined);
    assert.match(declined[0] ?? '', /Abort Merge will discard the changes to 1 file: both\.txt\./, `asked: ${JSON.stringify(declined)}`);
    assert.doesNotMatch(declined[0] ?? '', /unrelated/, 'the unrelated dirty file is not named');
    assert.ok(existsSync(join(gitDir(), 'MERGE_HEAD')), 'declined: the merge is still in progress');
    assert.equal(readFileSync(join(root(), 'both.txt'), 'utf8'), resolution, 'and the resolution is untouched');
    const held = () => git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/gongjubao/backup/').split('\n').filter(Boolean);
    const id = execFileSync('git', ['hash-object', '--stdin'], { cwd: root(), input: resolution, encoding: 'utf8' }).trim();
    // Declined, no backup ref is left behind (before, it was made before the question).
    assert.deepEqual(held().filter((line) => line.startsWith(id)), [], 'declined: no backup ref');

    await operation('abort', 'Abort Merge');
    assert.equal(existsSync(join(gitDir(), 'MERGE_HEAD')), false, 'confirmed: aborted');
    // Review 5: confirmed, a dated ref holds the copy, so even an immediate prune keeps it.
    const mine = held().filter((line) => line.startsWith(id));
    assert.equal(mine.length, 1, `a backup ref names the copy: ${JSON.stringify(held())}`);
    assert.match(mine[0] ?? '', / refs\/gongjubao\/backup\/\d{13}-\d+$/);
    git('gc', '-q', '--prune=now');
    assert.ok(inObjectStore(resolution), 'the copy survives gc --prune=now');
    git('update-ref', '-d', (mine[0] ?? '').split(' ')[1] ?? '');
  });

  it('lets go of kept refs older than 30 days, and keeps newer and undated ones', async () => {
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root(), input: 'kept\n', encoding: 'utf8' }).trim();
    const head = git('rev-parse', 'HEAD').trim();
    const old = [`refs/gongjubao/backup/${now - 31 * day}-1`, `refs/gongjubao/pruned/${now - 40 * day}-${head}`];
    const young = [`refs/gongjubao/backup/${now - 2 * day}-2`, `refs/gongjubao/removed/${head}`];
    for (const ref of [...old, ...young]) git('update-ref', ref, ref.includes('backup') ? blob : head);
    const listed = () => git('for-each-ref', '--format=%(refname)', 'refs/gongjubao/').split('\n').filter(Boolean);
    assert.deepEqual(old.filter((ref) => listed().includes(ref)), old, 'the control: the old refs exist before');
    const said: string[] = [];
    const output = { info: (text: string) => said.push(text), warn: (text: string) => said.push(text) } as unknown as Parameters<typeof sweepKeptRefs>[2];
    try {
      await sweepKeptRefs(new GitExecutor('git', undefined, undefined, undefined, () => false), root(), output, now);
      assert.deepEqual(old.filter((ref) => listed().includes(ref)), [], 'the refs older than 30 days are gone');
      assert.deepEqual(young.filter((ref) => listed().includes(ref)), young, 'a newer one and an undated one are kept');
      for (const ref of old) assert.ok(said.some((text) => text.includes(`dropped ${ref}`)), JSON.stringify(said));
      assert.ok(said.some((text) => /1 kept ref\(s\) .* carry no date/.test(text)), JSON.stringify(said));
    } finally {
      for (const ref of [...old, ...young]) try { git('update-ref', '-d', ref); } catch { /* gone */ }
    }
  });

  it('never deletes through a symref named like an old backup, and leaves the branch it names', async () => {
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    git('branch', '-f', 'precious', 'HEAD');
    const trap = `refs/gongjubao/backup/${now - 31 * day}-77`;
    git('symbolic-ref', trap, 'refs/heads/precious');
    const said: string[] = [];
    const output = { info: (text: string) => said.push(text), warn: (text: string) => said.push(text) } as unknown as Parameters<typeof sweepKeptRefs>[2];
    try {
      await sweepKeptRefs(new GitExecutor('git', undefined, undefined, undefined, () => false), root(), output, now);
      assert.equal(git('rev-parse', '--verify', '-q', 'refs/heads/precious').trim(), git('rev-parse', 'HEAD').trim(), 'the branch is still there');
      assert.equal(git('symbolic-ref', trap).trim(), 'refs/heads/precious', 'the symref is left alone');
      assert.ok(said.some((text) => text.includes(trap) && /symbolic refs/.test(text)), JSON.stringify(said));
    } finally {
      try { git('symbolic-ref', '-d', trap); } catch { /* gone */ }
      git('branch', '-D', 'precious');
    }
  });

  it('deletes nothing when a kept ref moved between the listing and the delete', async () => {
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const head = git('rev-parse', 'HEAD').trim();
    const moved = `refs/gongjubao/backup/${now - 31 * day}-1`;
    const other = `refs/gongjubao/backup/${now - 32 * day}-2`;
    git('update-ref', moved, head);
    git('update-ref', other, head);
    const elsewhere = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root(), input: 'moved\n', encoding: 'utf8' }).trim();
    // The injected race: the ref is repointed just before git runs the delete.
    const executor = new GitExecutor('git', undefined, undefined, undefined, () => false);
    const spawn = (executor as unknown as { spawn: (...args: unknown[]) => unknown }).spawn;
    (executor as unknown as { spawn: (...args: unknown[]) => unknown }).spawn = (...args: unknown[]) => {
      const argv = args[1] as string[];
      if (argv.includes('update-ref') && argv.includes('--stdin')) git('update-ref', moved, elsewhere);
      return spawn(...args);
    };
    const said: string[] = [];
    const output = { info: (text: string) => said.push(text), warn: (text: string) => said.push(text) } as unknown as Parameters<typeof sweepKeptRefs>[2];
    try {
      await sweepKeptRefs(executor, root(), output, now);
      assert.equal(git('rev-parse', moved).trim(), elsewhere, 'the moved ref is kept, at where it was moved to');
      assert.equal(git('rev-parse', other).trim(), head, 'and the transaction left the other one too');
      assert.ok(said.some((text) => /nothing was dropped/.test(text)), JSON.stringify(said));
    } finally {
      for (const ref of [moved, other]) try { git('update-ref', '-d', ref); } catch { /* gone */ }
    }
  });

  it('names the commits an aborted cherry-pick sequence undoes', async () => {
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    commitFile('seq.txt', 'base\n', 'base');
    git('checkout', '-q', '-B', 'side');
    const a = commitFile('a.txt', 'a\n', 'pick a');
    const b = commitFile('seq.txt', 'side\n', 'pick b');
    git('checkout', '-q', main);
    commitFile('seq.txt', 'main\n', 'main');
    try { git('cherry-pick', a, b); } catch { /* b conflicts after a landed */ }
    const head = git('rev-parse', 'HEAD').trim();
    const asked = await operation('abort', undefined);
    assert.match(asked[0] ?? '', /undo 1 commit made since it started/, `asked: ${JSON.stringify(asked)}`);
    assert.match(asked[0] ?? '', /pick a/, 'the landed commit is named');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'declined: nothing undone');
  });

  it('refuses an Abort when sequencer/head names no commit, and runs nothing', async () => {
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    commitFile('seq.txt', 'base\n', 'base');
    git('checkout', '-q', '-B', 'side');
    const a = commitFile('a.txt', 'a\n', 'pick a');
    const b = commitFile('seq.txt', 'side\n', 'pick b');
    const c = commitFile('c.txt', 'c\n', 'pick c');
    git('checkout', '-q', main);
    commitFile('seq.txt', 'main\n', 'main');
    try { git('cherry-pick', a, b, c); } catch { /* b conflicts after a landed; c is pending */ }
    const headFile = join(gitDir(), 'sequencer', 'head');
    const real = readFileSync(headFile, 'utf8');
    const todo = readFileSync(join(gitDir(), 'sequencer', 'todo'), 'utf8');
    const head = git('rev-parse', 'HEAD').trim();
    for (const garbage of ['--output=/dev/null', 'HEAD@{1}', main, 'deadbeef'.repeat(5)]) {
      errors.length = 0;
      writeFileSync(headFile, `${garbage}\n`);
      const asked = await operation('abort', 'Abort Cherry-Pick');
      assert.deepEqual(asked, [], `${garbage}: nothing asked`);
      assert.match(errors.join(' '), /sequencer\/head names no commit/, `${garbage}: said why: ${JSON.stringify(errors)}`);
      assert.equal(readFileSync(join(gitDir(), 'sequencer', 'todo'), 'utf8'), todo, `${garbage}: the pending picks are kept`);
      assert.ok(hasRef('CHERRY_PICK_HEAD'), `${garbage}: still mid-pick`);
      assert.equal(git('rev-parse', 'HEAD').trim(), head, `${garbage}: HEAD unchanged`);
    }
    // The control: with the real file the question is asked.
    writeFileSync(headFile, real);
    assert.match((await operation('abort', undefined))[0] ?? '', /undo 1 commit/);
  });

  it('names only the commits an aborted rebase has replayed, not the base\'s', async () => {
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    commitFile('seq.txt', 'base\n', 'base');
    git('checkout', '-q', '-B', 'side');
    commitFile('s0.txt', 's0\n', 'side clean');
    commitFile('seq.txt', 'side\n', 'side conflicting');
    git('checkout', '-q', main);
    commitFile('m1.txt', 'm1\n', 'main one');
    commitFile('m2.txt', 'm2\n', 'main two');
    commitFile('seq.txt', 'main\n', 'main three');
    git('checkout', '-q', 'side');
    try { git('rebase', main); } catch { /* the second commit conflicts */ }
    const head = git('rev-parse', 'HEAD').trim();
    const asked = await operation('abort', undefined);
    assert.match(asked[0] ?? '', /undo 1 commit made since it started/, `asked: ${JSON.stringify(asked)}`);
    assert.match(asked[0] ?? '', /side clean/, 'the replayed commit is named');
    assert.doesNotMatch(asked[0] ?? '', /main (one|two|three)/, 'the base\'s commits are not');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'declined: nothing undone');
    // And garbage in onto stops it like garbage in sequencer/head.
    const onto = join(gitDir(), 'rebase-merge', 'onto');
    const real = readFileSync(onto, 'utf8');
    writeFileSync(onto, 'HEAD@{1}\n');
    assert.deepEqual(await operation('abort', 'Abort Rebase'), [], 'nothing asked');
    assert.match(errors.join(' '), /rebase-merge\/onto names no commit/);
    assert.ok(existsSync(join(gitDir(), 'rebase-merge')), 'still mid-rebase');
    writeFileSync(onto, real);
  });

  it('still shows a cherry-pick sequence between picks as in progress', async () => {
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    commitFile('seq.txt', 'base\n', 'base');
    git('checkout', '-q', '-B', 'side');
    const b = commitFile('seq.txt', 'side\n', 'pick b');
    const c = commitFile('c.txt', 'c\n', 'pick c');
    git('checkout', '-q', main);
    commitFile('seq.txt', 'main\n', 'main');
    try { git('cherry-pick', b, c); } catch { /* b conflicts */ }
    write('seq.txt', 'resolved\n');
    git('add', 'seq.txt');
    // Committed by hand rather than --continue: CHERRY_PICK_HEAD goes, the sequence stays.
    git('commit', '-q', '--no-gpg-sign', '--no-edit');
    assert.equal(hasRef('CHERRY_PICK_HEAD'), false, 'the control: no CHERRY_PICK_HEAD');
    assert.ok(existsSync(join(gitDir(), 'sequencer', 'todo')), 'the control: the sequence is still there');
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => (extension.repositories.all[0]?.state as { operation?: string } | undefined)?.operation === 'cherry-pick', 'the operation to show as a cherry-pick');
  });

  /** Three commits, picked or reverted here; the first conflicts, and is resolved and staged. */
  const threeStopped = (kind: 'cherry-pick' | 'revert', ...options: string[]): string[] => {
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    commitFile('seq.txt', 'base\n', 'base');
    if (kind === 'cherry-pick') git('checkout', '-q', '-B', 'side');
    const ids = [commitFile('seq.txt', 'side\n', 'one'), commitFile('two.txt', 'two\n', 'two'), commitFile('three.txt', 'three\n', 'three')];
    if (kind === 'cherry-pick') git('checkout', '-q', main);
    commitFile('seq.txt', 'main\n', 'main');
    assert.throws(() => git(kind, ...(kind === 'revert' ? ['--no-edit'] : []), ...options, ...ids), 'the control: the first one conflicts');
    write('seq.txt', 'resolved\n');
    git('add', 'seq.txt');
    return ids;
  };
  const subjects = (count: number) => git('log', '--reverse', `-${count}`, '--format=%s').trim().split('\n');
  const inSequence = () => existsSync(join(gitDir(), 'sequencer', 'todo'));

  /** `--continue` in a terminal: git commits the first one, meets the lock at the second, and stops with no conflict and no head. */
  const stopBeforeTheSecond = (kind: 'cherry-pick' | 'revert'): void => {
    const hook = join(gitDir(), 'hooks', 'post-commit');
    const lock = join(gitDir(), 'index.lock');
    mkdirSync(join(gitDir(), 'hooks'), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\n: > '${lock}'\n`, { mode: 0o755 });
    try {
      assert.throws(() => git('-c', 'core.editor=true', '-c', 'commit.gpgSign=false', kind, '--continue'), 'the control: git stops');
    } finally {
      rmSync(hook, { force: true });
      rmSync(lock, { force: true });
    }
    assert.ok(inSequence() && !hasRef('CHERRY_PICK_HEAD') && !hasRef('REVERT_HEAD'), 'the control: a sequence without a head');
  };

  for (const kind of ['cherry-pick', 'revert'] as const) {
    it(`Continue of a ${kind} that git stopped before a commit names no way on while something is staged`, async () => {
      threeStopped(kind);
      stopBeforeTheSecond(kind);
      const head = git('rev-parse', 'HEAD').trim();
      write('staged-new.txt', 'only here\n');
      git('add', '--', 'staged-new.txt');
      const said = (await operation('continue', undefined, 'gongjubao.continueOperation')).join('\n');
      assert.match(said, /git stopped at [0-9a-f]+ "two".* Unstage or stash them first/, said);
      assert.doesNotMatch(said, /skip|git (cherry-pick|revert)/i, 'no command that can delete them');
      assert.equal(git('rev-parse', 'HEAD').trim(), head, 'nothing was run');
      assert.equal(readFileSync(join(root(), 'staged-new.txt'), 'utf8'), 'only here\n');
      if (kind === 'cherry-pick') {
        // Our own Skip names the file and keeps a copy.
        const asked = await operation('skip', 'Skip Commit');
        assert.match(asked[0] ?? '', /discard the changes to 1 file: staged-new\.txt/, JSON.stringify(asked));
        assert.ok(inObjectStore('only here\n'), 'a copy is kept');
      } else {
        // The control: what the message must not lead to.
        git('-c', 'commit.gpgSign=false', 'revert', '--skip');
      }
      assert.equal(existsSync(join(root(), 'staged-new.txt')), false, 'the control: a skip deletes the staged file');
    });

    it(`Continue of a ${kind} without commits leaves a normal conflict to git`, async () => {
      threeStopped(kind, '--no-commit');
      assert.ok(inSequence() && !hasRef('CHERRY_PICK_HEAD'), 'the control: a sequence whose conflict wrote no CHERRY_PICK_HEAD');
      const said = await operation('continue', undefined, 'gongjubao.continueOperation');
      assert.doesNotMatch(said.join('\n'), /git stopped at/);
    });

    it(`Continue of a ${kind} that git stopped before a commit does not run, and names the commit it would leave out`, async () => {
      const [, two] = threeStopped(kind, '-s', '-Xpatience') as [string, string, string];
      const made = (subject: string) => (kind === 'revert' ? `Revert "${subject}"` : subject);
      stopBeforeTheSecond(kind);
      const head = git('rev-parse', 'HEAD').trim();
      assert.deepEqual(subjects(2), ['main', made('one')], 'the control: only the first one is made');

      let command = '';
      // Each way to Continue: the command (the row and the button run it), and the list of the status bar.
      for (const way of kind === 'cherry-pick' ? ['gongjubao.continueOperation', 'gongjubao.showOperationActions'] : ['gongjubao.continueOperation']) {
        const said = await operation('continue', undefined, way);
        assert.equal(git('rev-parse', 'HEAD').trim(), head, `${way}: nothing was run; subjects ${JSON.stringify(subjects(3))}`);
        assert.ok(inSequence(), `${way}: the sequence is still there`);
        const named = /git stopped at ([0-9a-f]+) "two"/.exec(said.join('\n'));
        assert.ok(named && two.startsWith(named[1] as string), `${way}: the commit is named: ${JSON.stringify(said)}`);
        command = /, run (git .+?) in a terminal, and when that succeeded, /.exec(said.join('\n'))?.[1] ?? '';
        assert.deepEqual(command.split(' ').slice(0, -1).sort(), ['git', kind, '-s', '-Xpatience'].sort(), `${way}: the sequence's options: ${JSON.stringify(said)}`);
      }

      // What the message says to do gives all three.
      git('-c', 'commit.gpgSign=false', '-c', 'core.editor=true', ...command.split(' ').slice(1));
      assert.match(git('log', '-1', '--format=%B'), /^Signed-off-by: /m, 'with the options of the sequence');
      if (kind === 'cherry-pick') await operation('skip', 'Skip Commit');
      else git('-c', 'commit.gpgSign=false', 'revert', '--skip');
      assert.deepEqual(subjects(3), ['one', 'two', 'three'].map(made));
      assert.equal(inSequence(), false, 'the sequence is over');
      assert.deepEqual(errors, []);
    });

    it(`Continue of a ${kind} whose resolution was committed by hand goes on with the next commit`, async () => {
      threeStopped(kind);
      git('commit', '-q', '--no-gpg-sign', '-m', 'by hand');
      assert.ok(inSequence() && !hasRef('CHERRY_PICK_HEAD') && !hasRef('REVERT_HEAD'), 'the control: a sequence without a head');
      await operation('continue', undefined, 'gongjubao.continueOperation');
      assert.deepEqual(subjects(3), ['by hand', ...['two', 'three'].map((subject) => (kind === 'revert' ? `Revert "${subject}"` : subject))]);
      assert.equal(inSequence(), false, 'the sequence is over');
    });
  }

  it('Skip Commit on a stopped cherry-pick sequence names the resolution, keeps a copy, and applies the rest', async () => {
    // Asserted from outside the extension. Skip Commit is offered for a cherry-pick (below git 2.45 a pick made empty stops).
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    commitFile('both.txt', 'base\n', 'base');
    commitFile('unrelated.txt', 'tracked\n', 'unrelated');
    git('checkout', '-q', '-B', 'side');
    const a = commitFile('both.txt', 'theirs\n', 'pick a, conflicts');
    const b = commitFile('rest.txt', 'rest\n', 'pick b, the rest');
    git('checkout', '-q', main);
    commitFile('both.txt', 'ours\n', 'ours');
    try { git('cherry-pick', a, b); } catch { /* a conflicts */ }
    assert.ok(hasRef('CHERRY_PICK_HEAD'), 'the control: the pick stopped on a');
    const resolution = 'ours\ntheirs\nresolved by hand\n';
    write('both.txt', resolution);
    git('add', 'both.txt');
    write('unrelated.txt', 'edited, not part of the pick\n');
    write('untracked.txt', 'untracked\n');
    // The set the question must name, measured from outside: diff --name-only HEAD ∩ (unmerged ∪ staged).
    const lines = (text: string) => text.split('\n').filter(Boolean);
    const touched = new Set([...lines(git('diff', '--name-only', '--diff-filter=U')), ...lines(git('diff', '--name-only', '--cached', 'HEAD'))]);
    const expected = lines(git('diff', '--name-only', 'HEAD')).filter((path) => touched.has(path));
    assert.deepEqual(expected, ['both.txt']);
    const held = () => git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/gongjubao/backup/').split('\n').filter(Boolean);
    const id = execFileSync('git', ['hash-object', '--stdin'], { cwd: root(), input: resolution, encoding: 'utf8' }).trim();

    const asked = await operation('skip', 'Skip Commit');
    assert.match(asked[0] ?? '', /Skip Commit will discard the changes to 1 file: both\.txt\./, `asked: ${JSON.stringify(asked)}`);
    assert.doesNotMatch(asked[0] ?? '', /unrelated|untracked/, 'only the pick\'s file is named');
    const mine = held().filter((line) => line.startsWith(id));
    assert.equal(mine.length, 1, `a backup ref holds the resolution: ${JSON.stringify(held())}`);
    await waitFor(() => !hasRef('CHERRY_PICK_HEAD') && !existsSync(join(gitDir(), 'sequencer')), 'the sequence to finish');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'pick b, the rest', 'the rest of the sequence was applied');
    assert.equal(readFileSync(join(root(), 'rest.txt'), 'utf8'), 'rest\n');
    assert.equal(readFileSync(join(root(), 'both.txt'), 'utf8'), 'ours\n', 'the skipped pick left nothing');
    assert.equal(readFileSync(join(root(), 'unrelated.txt'), 'utf8'), 'edited, not part of the pick\n', 'the unrelated edit is intact');
    assert.equal(readFileSync(join(root(), 'untracked.txt'), 'utf8'), 'untracked\n', 'the untracked file is intact');
    assert.deepEqual(errors, []);
    git('update-ref', '-d', (mine[0] ?? '').split(' ')[1] ?? '');
  });

  it('Skip Commit past an initially empty commit asks nothing and applies the rest', async () => {
    // An initially empty commit stops the pick at every git version, `--empty=drop` or not (it covers only a pick made empty).
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    git('checkout', '-q', '-B', 'side');
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'empty from the start');
    const empty = git('rev-parse', 'HEAD').trim();
    const b = commitFile('after-empty.txt', 'after\n', 'after the empty one');
    git('checkout', '-q', main);
    try { git('cherry-pick', '--empty=drop', empty, b); } catch { /* stops on the empty commit */ }
    assert.ok(hasRef('CHERRY_PICK_HEAD'), 'the control: the pick stopped on the empty commit');
    const asked = await operation('skip', 'Skip Commit');
    assert.deepEqual(asked, [], 'nothing to discard, so no question');
    await waitFor(() => !hasRef('CHERRY_PICK_HEAD') && !existsSync(join(gitDir(), 'sequencer')), 'the sequence to finish');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'after the empty one', 'the rest was applied');
    assert.deepEqual(errors, []);
  });

  /** `side` (one commit that applies, one that conflicts, one more) stopped on the second commit of a rebase onto the start branch. */
  const stoppedRebase = (args: readonly string[] = []): void => {
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    commitFile('seq.txt', 'base\n', 'base');
    commitFile('untouched.txt', 'untouched\n', 'a file neither side changes');
    commitFile('both-versions.txt', 'committed\n', 'another');
    commitFile('was-tracked.txt', 'tracked on side\n', 'a file the base removes');
    git('checkout', '-q', '-B', 'side');
    commitFile('replayed.txt', 'replayed\n', 'side clean');
    commitFile('seq.txt', 'side\n', 'side conflicting');
    commitFile('later.txt', 'later\n', 'side later');
    git('checkout', '-q', main);
    git('rm', '-q', 'was-tracked.txt');
    commitFile('seq.txt', 'main\n', 'main');
    git('checkout', '-q', 'side');
    try { git('rebase', '--no-autostash', ...args, main); } catch { /* the second commit conflicts */ }
    assert.match(git('status', '--porcelain'), /^AA|^UU seq\.txt$/m, 'the control: the rebase stopped on seq.txt');
  };
  const backups = (): string[] => git('for-each-ref', '--format=%(objectname)', 'refs/gongjubao/backup/').split('\n').filter(Boolean);
  const idOf = (text: string): string => execFileSync('git', ['hash-object', '--stdin'], { cwd: root(), input: text, encoding: 'utf8' }).trim();
  const onDisk = (path: string): string => readFileSync(join(root(), path), 'utf8');

  for (const [action, label, args] of [
    ['abort', 'Abort Rebase', ['--merge']], ['abort', 'Abort Rebase', ['--apply']], ['skip', 'Skip Commit', ['--merge']], ['skip', 'Skip Commit', ['--apply']],
  ] as const) {
    it(`${label} (${args[0]}) names and copies each unstaged edit, in files the rebase did not touch too`, async () => {
      stoppedRebase(args);
      write('untouched.txt', 'edit in an untouched file\n');
      write('replayed.txt', 'edit in a replayed file\n');
      write('both-versions.txt', 'the staged version\n');
      git('add', 'both-versions.txt');
      write('both-versions.txt', 'the version on disk\n');
      write('untracked.txt', 'untracked\n');
      const asked = await operation(action, label);
      // git's own answer first: it discarded the edits and kept the untracked file.
      assert.equal(onDisk('untouched.txt'), 'untouched\n', 'the control: git discarded the unstaged edit');
      assert.equal(onDisk('replayed.txt'), 'replayed\n');
      assert.equal(onDisk('untracked.txt'), 'untracked\n', 'the control: git kept the untracked file');
      for (const path of ['seq.txt', 'untouched.txt', 'replayed.txt', 'both-versions.txt']) assert.ok((asked[0] ?? '').includes(path), `${path} is named: ${JSON.stringify(asked)}`);
      assert.doesNotMatch(asked[0] ?? '', /untracked|later|was-tracked/, 'a file git keeps is not named');
      for (const text of ['edit in an untouched file\n', 'edit in a replayed file\n', 'the staged version\n', 'the version on disk\n']) {
        assert.ok(backups().includes(idOf(text)), `a backup ref holds ${JSON.stringify(text)}`);
      }
      assert.deepEqual(errors, []);
    });
  }

  it('Abort Rebase copies every file, past the 20 it names and whatever the name, and not after a Cancel', async () => {
    const odd = process.platform === 'win32' ? ['sp ace.txt'] : ['sp ace.txt', '"quoted" \\t.txt', 'new\nline.txt', 'cr\r', '-dash.txt'];
    const paths = [...odd, ...Array.from({ length: 30 }, (_, i) => `many-${i}.txt`)];
    for (const path of paths) write(path, 'committed\n');
    git('add', '--', ...paths);
    git('commit', '-q', '--no-gpg-sign', '-m', 'many');
    stoppedRebase();
    for (const [i, path] of paths.entries()) write(path, `edit ${i}\n`);
    const before = backups();
    assert.match((await operation('abort', undefined))[0] ?? '', new RegExp(`changes to ${paths.length + 1} files`));
    assert.deepEqual(backups(), before, 'declined: no backup ref');
    assert.equal(onDisk('many-29.txt'), `edit ${paths.length - 1}\n`, 'declined: the edit is there');
    await operation('abort', 'Abort Rebase');
    assert.equal(onDisk('many-29.txt'), 'committed\n', 'the control: git discarded the edits');
    const held = backups();
    assert.deepEqual(paths.filter((_, i) => !held.includes(idOf(`edit ${i}\n`))), [], 'each edit has a copy');
  });

  it('Abort Rebase names and copies an ignored file where the branch has a tracked one', async () => {
    stoppedRebase();
    write('was-tracked.txt', 'mine, ignored\n');
    write('other-ignored.txt', 'kept\n');
    const exclude = join(gitDir(), 'info', 'exclude');
    const excluded = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    mkdirSync(join(gitDir(), 'info'), { recursive: true });
    writeFileSync(exclude, 'was-tracked.txt\nother-ignored.txt\n');
    try {
      const asked = await operation('abort', 'Abort Rebase');
      assert.equal(onDisk('was-tracked.txt'), 'tracked on side\n', 'the control: git replaced the ignored file');
      assert.equal(onDisk('other-ignored.txt'), 'kept\n');
      assert.match(asked[0] ?? '', /was-tracked\.txt/);
      assert.doesNotMatch(asked[0] ?? '', /other-ignored/);
      assert.ok(backups().includes(idOf('mine, ignored\n')), 'a backup ref holds it');
    } finally {
      writeFileSync(exclude, excluded);
      rmSync(join(root(), 'other-ignored.txt'), { force: true });
    }
  });

  it('Abort Rebase does not name a submodule, whose changes git keeps', async () => {
    const sub = join(root(), 'sub');
    mkdirSync(sub);
    const inSub = (...args: string[]) => execFileSync('git', ['-C', sub, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgSign=false', ...args], { encoding: 'utf8' });
    try {
      inSub('init', '-q');
      write('sub/f.txt', 'f\n');
      inSub('add', 'f.txt');
      inSub('commit', '-q', '-m', 'f');
      git('add', 'sub');
      git('commit', '-q', '--no-gpg-sign', '-m', 'a gitlink');
      stoppedRebase();
      write('sub/f.txt', 'edit in the submodule\n');
      assert.match(git('diff', '--name-only'), /^sub$/m, 'the control: git diff lists the submodule');
      const asked = await operation('abort', 'Abort Rebase');
      assert.equal(existsSync(join(gitDir(), 'rebase-merge')), false, 'aborted');
      assert.equal(onDisk('sub/f.txt'), 'edit in the submodule\n', 'the control: git kept the edit');
      assert.match(asked[0] ?? '', /changes to 1 file: seq\.txt and undo/, JSON.stringify(asked));
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  const posix = process.platform === 'win32' ? it.skip : it;
  posix('Abort Rebase goes ahead where the base has a link in the place of a tracked folder', async () => {
    commitFile('dir/f', 'in the folder\n', 'a folder');
    commitFile('real/f', 'behind the link\n', 'another folder');
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    git('checkout', '-q', '-B', 'side');
    commitFile('seq.txt', 'side\n', 'side conflicting');
    git('checkout', '-q', main);
    git('rm', '-q', '-r', 'dir');
    symlinkSync('real', join(root(), 'dir'));
    git('add', 'dir');
    commitFile('seq.txt', 'main\n', 'a link for the folder');
    git('checkout', '-q', 'side');
    try { git('rebase', '--no-autostash', main); } catch { /* the conflict */ }
    assert.ok(existsSync(join(gitDir(), 'rebase-merge')), 'the control: stopped');
    const asked = await operation('abort', 'Abort Rebase');
    assert.deepEqual(errors, []);
    assert.equal(existsSync(join(gitDir(), 'rebase-merge')), false, 'aborted');
    assert.doesNotMatch(asked[0] ?? '', /dir\/f|real/);
    assert.equal(onDisk('dir/f'), 'in the folder\n');
  });

  posix('Abort Rebase copies nothing from behind a link that the user put in the place of a tracked folder', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'gongjubao-outside-'));
    try {
      commitFile('folder/f', 'tracked\n', 'a folder');
      stoppedRebase();
      writeFileSync(join(outside, 'f'), 'a secret outside the repository\n');
      rmSync(join(root(), 'folder'), { recursive: true });
      symlinkSync(outside, join(root(), 'folder'));
      const asked = await operation('abort', 'Abort Rebase');
      assert.equal(inObjectStore('a secret outside the repository\n'), false, 'the outside file is not in the object store');
      assert.match(asked[0] ?? '', /No copy is kept of folder\/f /, JSON.stringify(asked));
      assert.equal(readFileSync(join(outside, 'f'), 'utf8'), 'a secret outside the repository\n');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  posix('Abort Rebase reads past a file named HEAD, names what has no copy, and keeps an odd name on its line', async () => {
    commitFile('linked.txt', 'tracked\n', 'to be a link');
    commitFile('a\nname.txt', 'tracked\n', 'a newline in the name');
    commitFile('removed.txt', 'tracked\n', 'to be deleted');
    const raw = Buffer.concat([Buffer.from(`${root()}/`), Buffer.from([0x62, 0xe9]), Buffer.from('.txt')]);
    try {
      writeFileSync(raw, 'tracked\n');
      git('add', '--', '.');
      git('commit', '-q', '--no-gpg-sign', '-m', 'a name that is not UTF-8');
      stoppedRebase();
      write('HEAD', 'a file\n');
      rmSync(join(root(), 'linked.txt'));
      symlinkSync('nowhere', join(root(), 'linked.txt'));
      write('a\nname.txt', 'edited\n');
      rmSync(join(root(), 'removed.txt'));
      writeFileSync(raw, 'edited too\n');
      const asked = await operation('abort', 'Abort Rebase');
      assert.deepEqual(errors, []);
      const [question = '', ...detail] = (asked[0] ?? '').split('\n');
      assert.ok(question.includes('a\\nname.txt') && question.includes('undo 1 commit'), `one line: ${JSON.stringify(asked)}`);
      const without = detail.find((line) => line.startsWith('No copy is kept of')) ?? '';
      assert.ok(without.includes('linked.txt') && without.includes('b\ufffd.txt'), JSON.stringify(asked));
      assert.doesNotMatch(without, /removed|name\.txt|seq/);
      assert.ok(backups().includes(idOf('edited\n')), 'the regular file has its copy');
    } finally {
      // Not left on disk for a later reader of the workspace: not every tool can open such a name.
      for (const path of [raw, join(root(), 'HEAD'), join(root(), 'a\nname.txt')]) rmSync(path, { force: true });
    }
  });
});
