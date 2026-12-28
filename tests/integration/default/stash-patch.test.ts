import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { reset, write, git, root } from '../support/harness';
import {
  stashListArgs, parseStashList, stashPushArgs, stashApplyArgs, stashBranchArgs,
  stashDropArgs, stashClearArgs,
} from '../../../src/core/stash/stash';
import { createPatchArgs, affectedFiles, applyArgs, stripCandidates } from '../../../src/core/patch/apply';

/**
 * Stash and patches, against real git.
 *
 * @covers REQ-SHV-001
 * @covers REQ-SHV-004
 * @covers REQ-SHV-006
 * @covers REQ-SHV-020
 * @covers REQ-SHV-021
 *
 * The stash options are the kind that read interchangeably and are not — `--keep-index` on
 * `push` and `--index` on `apply` — so each is executed rather than inspected.
 */
describe('IT-SHV-001 — stash and patch argument lists, executed', function () {
  this.timeout(60_000);

  /** git with stdin, for the `apply` commands that read a patch there. */
  const gitIn = (input: string, ...args: string[]): string =>
    execFileSync('git', args, {
      cwd: root(),
      encoding: 'utf8',
      input,
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });

  const quietly = (...args: string[]): void => {
    try {
      git(...args);
    } catch {
      // Nothing of that kind to undo.
    }
  };

  afterEach(() => {
    quietly('stash', 'clear');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'fromstash');
  });

  const staged = async (): Promise<void> => {
    await reset();
    write('s.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    write('s.txt', 'STAGED\n');
    git('add', 's.txt');
    write('s.txt', 'STAGED then UNSTAGED\n');
  };

  it('keeps the index with --keep-index, which is a push option', async () => {
    // REQ-SHV-001: "all changes already added to the index are left intact".
    await staged();
    git(...stashPushArgs({ message: 'kept', keepIndex: true }));
    assert.equal(git('status', '--porcelain', '--', 's.txt').trim(), 'M  s.txt',
      'the staged change is still staged');
    assert.equal(readFileSync(join(root(), 's.txt'), 'utf8'), 'STAGED\n',
      'and the working tree matches the index');
  });

  it('reinstates the index with --index, which is an apply option', async () => {
    // The pair that reads interchangeably. `--index` belongs to apply, not to push.
    await staged();
    git(...stashPushArgs({ message: 'both sides' }));
    assert.equal(git('status', '--porcelain', '--', 's.txt').trim(), '', 'the tree is clean after stashing');

    git(...stashApplyArgs('stash@{0}', { reinstateIndex: true }));
    assert.equal(git('status', '--porcelain', '--', 's.txt').trim(), 'MM s.txt',
      'both the staged and the unstaged change came back');
  });

  it('reads the list with message, branch and date', async () => {
    await staged();
    git(...stashPushArgs({ message: 'first\nsecond' }));
    const entries = parseStashList(git(...stashListArgs()));

    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.branch, 'main');
    assert.equal(entries[0]?.ref, 'stash@{0}');
    // `%B` keeps the newline that `%gs` collapses — measured, and the reason for the format.
    assert.match(entries[0]?.message ?? '', /first\nsecond/);
    assert.match(entries[0]?.date ?? '', /^\d{4}-\d{2}-\d{2}T/);
  });

  it('creates a branch from a stash, and git drops the stash itself', async () => {
    await staged();
    git(...stashPushArgs({ message: 'for a branch' }));
    git(...stashBranchArgs('fromstash', 'stash@{0}'));

    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'fromstash');
    assert.equal(git(...stashListArgs()).trim(), '',
      'git drops the stash on success — so nothing may drop it again');
  });

  it('keeps the stash when a pop conflicts', async () => {
    // REQ-SHV-006's acceptance: "A conflicting pop leaves the entry in git stash list."
    await reset();
    write('c.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    write('c.txt', 'stashed\n');
    git(...stashPushArgs({ message: 'will conflict' }));
    write('c.txt', 'diverged\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'diverged');

    assert.throws(() => git(...stashApplyArgs('stash@{0}', { pop: true })),
      'the control: the pop really does fail');
    assert.equal(parseStashList(git(...stashListArgs())).length, 1,
      'and the stash survived it');

    git('checkout', '-q', '--force', '--', 'c.txt');
    git(...stashDropArgs('stash@{0}'));
    assert.equal(git(...stashClearArgs()), '');
  });

  it('builds a patch from two of five files that restores exactly those two', async () => {
    // REQ-SHV-020's acceptance, verbatim.
    await reset();
    for (const n of ['1', '2', '3', '4', '5']) write(`f${n}.txt`, `orig${n}\n`);
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'five');
    for (const n of ['1', '2', '3', '4', '5']) write(`f${n}.txt`, `CHANGED${n}\n`);

    const patch = git(...createPatchArgs({ commit: null, paths: ['f1.txt', 'f2.txt'], reverse: false, staged: false }));
    assert.deepEqual(affectedFiles(patch), ['f1.txt', 'f2.txt']);

    git('checkout', '--', 'f1.txt', 'f2.txt');
    assert.equal(readFileSync(join(root(), 'f1.txt'), 'utf8'), 'orig1\n', 'the control: reverted');

    gitIn(patch, ...applyArgs(1, {}));
    assert.equal(readFileSync(join(root(), 'f1.txt'), 'utf8'), 'CHANGED1\n');
    assert.equal(readFileSync(join(root(), 'f2.txt'), 'utf8'), 'CHANGED2\n');
    for (const n of ['3', '4', '5']) {
      assert.equal(readFileSync(join(root(), `f${n}.txt`), 'utf8'), `CHANGED${n}\n`, 'the others are untouched');
    }
  });

  it('applies a patch carrying an extra leading directory', async () => {
    // REQ-SHV-021's acceptance. Which strip level works is a question only the working tree
    // can answer, so each candidate is offered to `git apply --check`.
    await reset();
    write('d.txt', 'orig\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'one');
    write('d.txt', 'CHANGED\n');

    const patch = git(...createPatchArgs({ commit: null, paths: ['d.txt'], reverse: false, staged: false }));
    const deep = patch.replace(/ a\/d\.txt/g, ' a/extra/d.txt').replace(/ b\/d\.txt/g, ' b/extra/d.txt')
      .replace(/^--- a\/d\.txt$/m, '--- a/extra/d.txt').replace(/^\+\+\+ b\/d\.txt$/m, '+++ b/extra/d.txt');
    git('checkout', '--', 'd.txt');

    const works: number[] = [];
    for (const strip of stripCandidates(affectedFiles(deep))) {
      try {
        gitIn(deep, ...applyArgs(strip, { check: true }));
        works.push(strip);
      } catch {
        // This level does not match the working tree.
      }
    }
    assert.deepEqual(works, [2], 'only -p2 matches, and -p1 does not — the control both ways');

    gitIn(deep, ...applyArgs(2, {}));
    assert.equal(readFileSync(join(root(), 'd.txt'), 'utf8'), 'CHANGED\n');
  });

  it('applies only the named file with --include', async () => {
    // REQ-SHV-022's "skip this file" is built on this flag, so it is executed rather than
    // assumed — `git apply` is atomic by default, and --include is what narrows it.
    await reset();
    for (const n of ['1', '2']) write(`i${n}.txt`, `orig${n}\n`);
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two');
    for (const n of ['1', '2']) write(`i${n}.txt`, `CHANGED${n}\n`);

    const patch = git(...createPatchArgs({ commit: null, paths: ['i1.txt', 'i2.txt'], reverse: false, staged: false }));
    git('checkout', '--', 'i1.txt', 'i2.txt');

    gitIn(patch, ...applyArgs(1, {}), '--include', 'i1.txt');
    assert.equal(readFileSync(join(root(), 'i1.txt'), 'utf8'), 'CHANGED1\n');
    assert.equal(readFileSync(join(root(), 'i2.txt'), 'utf8'), 'orig2\n', 'the other file was left alone');
  });
});
