/**
 * A comparison invoked from the log compares *that* commit, and says so when it cannot
 * (REQ-DIF-040, REQ-DIF-041).
 *
 * @covers REQ-DIF-040, REQ-DIF-041, REQ-DIF-124, REQ-DIF-125
 */

import { describe, it, expect, vi } from 'vitest';
import {
  DEFAULT_LEFT, invocationOf, isWholeCommit, leftSideFor, missingTargetMessage, REVISION_RELATIVE,
} from '../src/core/diff/target.ts';
import { HEAD } from '../src/core/diff/revision.ts';
import { COMPARISON_COMMANDS } from '../src/core/diff/commands.ts';
import { otherWorktrees, parseWorktrees, worktreeListArgs } from '../src/core/branches/manage.ts';
import { parseWorktreeFiles, worktreeChanges, worktreeFilesArgs, WorktreeListingError, WORKTREE_FILE_LIMIT } from '../src/core/compare/worktree.ts';
import { worktreeDiff, WorktreeHashes } from '../src/compare/worktree-files.ts';
import { OneQueued } from '../src/core/compare/queue.ts';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { comparisonId } from '../src/core/compare/stack.ts';
import { readFileSync } from 'node:fs';

const HASH = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';

describe('UT-DIF-040 — the invoking surface decides what is compared', () => {
  it('reads the log\'s two strings as a commit and a path', () => {
    // What the log's file menu sends. Before this it matched neither a tree node nor a URI and
    // fell through to the active text editor, which is the whole defect.
    expect(invocationOf(HASH, 'src/app.ts'))
      .toEqual({ kind: 'revision', hash: HASH, path: 'src/app.ts' });
    expect(invocationOf('a1b2c3d', 'a.ts').kind).toBe('revision');
  });

  it('keeps only a path inside the repository, like every other path sink', () => {
    // `openDiff` opens `Uri.file(root/path)` as the working side, and the Log webview's
    // `fileAction` forwards its `path` to these commands unchecked, so a path that climbs out
    // of the repository is classified as no target rather than passed on.
    for (const outside of ['../../etc/passwd', 'src/../../x', '.git/config', '/etc/passwd', 'a/.git/HEAD']) {
      expect(invocationOf(HASH, outside), outside).toEqual({ kind: 'none' });
    }
    expect(invocationOf(HASH, './src/app.ts')).toEqual({ kind: 'revision', hash: HASH, path: 'src/app.ts' });
  });

  it('reads a tree row as a node for the adapter to resolve', () => {
    const node = { entry: { repository: 'app', path: 'src/app.ts' } };
    expect(invocationOf(node)).toEqual({ kind: 'node', node });
  });

  it('reads a bare hash as a whole commit, never as a file', () => {
    // Half the log's menu passes a hash alone to mean "this commit", with no file in hand.
    // Reading that as a path would compare a file named after a commit; REQ-DIF-042 says it
    // opens the review window for everything that commit touched.
    expect(invocationOf(HASH)).toEqual({ kind: 'commit', hash: HASH });
    expect(invocationOf(HASH, '')).toEqual({ kind: 'commit', hash: HASH });
    expect(invocationOf(undefined, undefined).kind).toBe('none');
    expect(invocationOf(null).kind).toBe('none');
  });

  it('reads two hashes as two commits, not a commit and a file', () => {
    // `Compare Versions` over a two-row selection. A path of pure hex would be misread here,
    // and that ambiguity is inherent in positional arguments — a file named `a1b2c3d` with no
    // extension is rarer than the case this serves.
    const other = 'f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a39281';
    expect(invocationOf(HASH, other)).toEqual({ kind: 'commits', left: HASH, right: other });
  });

  it('compares a whole commit against the working tree', () => {
    // REQ-DIF-042's own acceptance, at the level a unit can see it: the left side is the
    // commit, and the invocation says the comparison covers every file it touched.
    const invocation = invocationOf(HASH);
    expect(isWholeCommit(invocation)).toBe(true);
    expect(leftSideFor('compareWithLocal', invocation, HEAD))
      .toEqual({ kind: 'commit', rev: HASH });
    expect(isWholeCommit(invocationOf(HASH, 'src/app.ts'))).toBe(false);
    expect(isWholeCommit(invocationOf({ entry: {} }))).toBe(false);
  });

  it('takes the first of two commits as the left side', () => {
    const other = 'f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a39281';
    expect(leftSideFor('compareWithLocal', invocationOf(HASH, other), HEAD))
      .toEqual({ kind: 'commit', rev: HASH });
  });

  it('takes it for Compare Versions too, which is the command two commits exist for', () => {
    // **The regression this test was written for.** The `commits` branch sat *below* the
    // `REVISION_RELATIVE[command] === undefined` return, so it was unreachable for every
    // command outside that table — `compareVersions` among them. Two selected commits
    // therefore compared the fallback (`HEAD`) against the right-hand one, which is not
    // what either of them was.
    //
    // The control: the same invocation with a command that *is* in the table already
    // passed before the fix, so a test using only `compareWithLocal` could not have failed.
    const other = 'f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a39281';
    const invocation = invocationOf(HASH, other);
    expect(leftSideFor('compareVersions', invocation, HEAD))
      .toEqual({ kind: 'commit', rev: HASH });
    expect(leftSideFor('compareVersions', invocation, HEAD)).not.toEqual(HEAD);
    // And no other invocation shape is affected: a lone commit still reads the table.
    expect(leftSideFor('compareVersions', invocationOf(HASH), HEAD)).toEqual(HEAD);
  });

  it('does not mistake arbitrary strings for a revision', () => {
    // A webview message is not trusted input. `zzz` is not a hash and must not become one.
    expect(invocationOf('zzzzzzz', 'a.ts').kind).toBe('none');
    expect(invocationOf('HEAD', 'a.ts').kind).toBe('none');
  });

  it('compares the commit that was right-clicked, not HEAD', () => {
    // The requirement's own acceptance: a file under a commit five back compares *that*
    // version. `HEAD` here was the reported bug, not a default.
    const invocation = invocationOf(HASH, 'src/app.ts');
    expect(leftSideFor('compareWithLocal', invocation, HEAD))
      .toEqual({ kind: 'commit', rev: HASH });
    expect(leftSideFor('compareBeforeWithLocal', invocation, HEAD))
      .toEqual({ kind: 'commit', rev: `${HASH}~1` });
  });

  it('keeps the HEAD-relative default away from a commit', () => {
    // A file in the changes view is a working-tree file, and "before" is the commit before
    // HEAD. This is the behaviour that was already right and must not move.
    const node = invocationOf({ entry: {} });
    expect(leftSideFor('compareWithLocal', node, HEAD)).toEqual(HEAD);
    expect(leftSideFor('compareBeforeWithLocal', node, DEFAULT_LEFT.compareBeforeWithLocal))
      .toEqual({ kind: 'commit', rev: 'HEAD~1' });
  });

  it('leaves commands that name their own left side alone', () => {
    // `compareWithLatest` is the latest *repository* version — HEAD by definition, whoever
    // asks. Making every command revision-relative would break it.
    const invocation = invocationOf(HASH, 'src/app.ts');
    expect(leftSideFor('compareWithLatest', invocation, HEAD)).toEqual(HEAD);
    expect(leftSideFor('compareWithBranch', invocation, { kind: 'commit', rev: 'main' }))
      .toEqual({ kind: 'commit', rev: 'main' });
    expect(Object.keys(REVISION_RELATIVE).sort())
      .toEqual(['compareBeforeWithLocal', 'compareWithLocal']);
  });
});

describe('UT-DIF-041 — a command that cannot act says so', () => {
  it('names the command and where to select something', () => {
    // A pattern and its argument, not a sentence: REQ-A11Y-020 forbids the pure layer from
    // concatenating prose, so the title is a placeholder the adapter substitutes.
    const message = missingTargetMessage('Compare with Local');
    expect(message.args).toEqual(['Compare with Local']);
    expect(message.message).toContain('{0}');
    expect(message.message).toContain('Changes view');
    expect(message.message).toContain('log');
  });

  it('has a title to name for every comparison command that can fail this way', () => {
    // The message is built from `COMPARISON_COMMANDS`. A command registered without an entry
    // there would fall back to its bare id — "compareWithLocal needs a file" — so this is the
    // check that keeps the sentence readable as the set grows.
    for (const id of ['compareWithLocal', 'compareBeforeWithLocal', 'compareWithLatest',
      'compareWithBranch', 'compareWithRevision', 'compareVersions']) {
      const entry = COMPARISON_COMMANDS.find((command) => command.id === `gongjubao.${id}`);
      expect(entry?.title, id).toBeTruthy();
      expect(missingTargetMessage(entry.title).args).toEqual([entry.title]);
    }
  });
});

describe('UT-DIF-124 — Compare with Worktree… beside Compare with Branch or Tag…', () => {
  // Measured on git 2.56: a bare repository's record has no HEAD line; a deleted worktree's folder is prunable.
  const porcelain = [
    'worktree /w/repo.git', 'bare', '',
    'worktree /w/main', 'HEAD 1111111111111111111111111111111111111111', 'branch refs/heads/main', '',
    'worktree /w/with space', 'HEAD 2222222222222222222222222222222222222222', 'branch refs/heads/feature/x', '',
    'worktree /w/detached', 'HEAD 3333333333333333333333333333333333333333', 'detached', '',
    'worktree /w/gone', 'HEAD 4444444444444444444444444444444444444444', 'branch refs/heads/g',
    'prunable gitdir file points to non-existent location', '',
  ].join('\n');

  it('offers every other worktree with files on disk: not this one, not the bare repository, not a prunable one', () => {
    expect(otherWorktrees(parseWorktrees(porcelain), ['/w/main/'], () => true).map((each) => each.path))
      .toEqual(['/w/with space', '/w/detached']);
  });

  it('knows this worktree by either spelling of its path, and leaves nothing when it is the only one', () => {
    const only = parseWorktrees('worktree /w/main\nHEAD 1111111111111111111111111111111111111111\nbranch refs/heads/main\n');
    expect(otherWorktrees(only, ['/link/main', '/w/main'], () => true)).toEqual([]);
    expect(otherWorktrees(only, ['/w/other'], () => true)).toHaveLength(1);
  });

  it('leaves out a submodule\'s main worktree, which git lists as its git directory with no .git entry', () => {
    // Measured on git 2.56, run in a submodule `sub` of `/w/sup`, with a linked worktree of it beside.
    const listed = parseWorktrees([
      'worktree /w/sup/.git/modules/sub', `HEAD ${'1'.repeat(40)}`, 'branch refs/heads/main', '',
      'worktree /w/sub-wt', `HEAD ${'2'.repeat(40)}`, 'detached', '',
    ].join('\0'));
    const checkouts = new Set(['/w/sup/sub', '/w/sub-wt']);
    expect(otherWorktrees(listed, ['/w/sup/sub'], (path) => checkouts.has(path)).map((each) => each.path)).toEqual(['/w/sub-wt']);
  });

  it('lists with -z from git 2.36, and keeps a path with a newline or a trailing space whole', () => {
    expect(worktreeListArgs({ major: 2, minor: 36, patch: 0 })).toEqual(['worktree', 'list', '--porcelain', '-z']);
    expect(worktreeListArgs({ major: 2, minor: 35, patch: 9 })).toEqual(['worktree', 'list', '--porcelain']);
    expect(worktreeListArgs(null)).toEqual(['worktree', 'list', '--porcelain']);
    // Measured on git 2.56 with `-z`: each field ends in NUL, a record in a second NUL.
    const z = ['worktree /w/a', `HEAD ${'1'.repeat(40)}`, 'branch refs/heads/main', '',
      'worktree /w/nl\nworktree /etc', `HEAD ${'2'.repeat(40)}`, 'detached', '',
      'worktree /w/trail ', `HEAD ${'3'.repeat(40)}`, 'detached', '', ''].join('\0');
    expect(parseWorktrees(z).map((each) => each.path)).toEqual(['/w/a', '/w/nl\nworktree /etc', '/w/trail ']);
  });

  it('has a title for the message a command without a file gives', () => {
    expect(COMPARISON_COMMANDS.find((command) => command.id === 'gongjubao.compareWithWorktree')?.title)
      .toBe('Compare with Worktree…');
  });

  it('sits in every menu that has Compare with Branch or Tag…, right after it', () => {
    const menus = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).contributes.menus;
    const places = Object.entries(menus).filter(([, items]) => items.some((item) => item.command === 'gongjubao.compareWithBranch'));
    expect(places.map(([menu]) => menu).sort()).toEqual(['commandPalette', 'gongjubao.explorerGit', 'gongjubao.git', 'webview/context']);
    for (const [menu, items] of places) {
      const branch = items.findIndex((item) => item.command === 'gongjubao.compareWithBranch');
      const worktree = items.find((item) => item.command === 'gongjubao.compareWithWorktree');
      expect(worktree, menu).toBeTruthy();
      expect(items[branch + 1], menu).toBe(worktree);
      if (menu !== 'commandPalette') expect(worktree.group.split('@')[0], menu).toBe(items[branch].group.split('@')[0]);
    }
  });
});

describe('UT-DIF-125 — a folder compared with the same folder of another worktree', () => {
  /** Two scratch worktree folders, and a git whose `ls-files` lists what is on disk there, or what `listed` says. */
  const sides = () => {
    const base = mkdtempSync(join(tmpdir(), 'ut-dif-125-'));
    const [theirs, ours] = [join(base, 'theirs'), join(base, 'ours')];
    mkdirSync(theirs); mkdirSync(ours);
    const git = { listed: undefined, failing: undefined, async run(args, { cwd, onStdout }) {
      if (this.failing) return { exitCode: 128, stderr: this.failing };
      onStdout((this.listed ?? readdirSync(cwd)).map((name) => `${name}\0`).join(''));
      return { exitCode: 0, stderr: '' };
    } };
    return { base, theirs, ours, git, done: () => rmSync(base, { recursive: true, force: true }) };
  };

  it('lists a worktree comparison once at a time on refresh, with one more waiting that later calls share', async () => {
    const queue = new OneQueued();
    let runs = 0;
    let release;
    const work = () => { runs++; const at = runs; return new Promise((done) => { release = () => done(at); }); };
    const [a, b, c] = [queue.run('k', work), queue.run('k', work), queue.run('k', work)];
    expect(runs).toBe(1);
    expect(b).toBe(c);
    release();
    expect(await a).toBe(1);
    await vi.waitFor(() => expect(runs).toBe(2));
    release();
    expect([await b, await c]).toEqual([2, 2]);
    // Nothing running: the next call starts at once; a failed run still lets the waiting one start.
    const d = queue.run('k', () => Promise.reject(new Error('x')));
    const e = queue.run('k', async () => 'after');
    await expect(d).rejects.toThrow('x');
    expect(await e).toBe('after');
  });

  it('refuses a side over the limit, and a failing ls-files, with the side and git\'s words', async () => {
    const { theirs, ours, git, done } = sides();
    try {
      git.listed = ['a', 'b', 'c', 'd'];
      const over = await worktreeDiff(git, ours, theirs, undefined, new WorktreeHashes(), 3).catch((error) => error);
      expect(over).toBeInstanceOf(WorktreeListingError);
      expect(over.failure).toEqual({ count: 4, limit: 3 });
      expect([theirs, ours]).toContain(over.side);
      git.failing = 'fatal: refused';
      const failed = await worktreeDiff(git, ours, theirs, undefined, new WorktreeHashes()).catch((error) => error);
      expect(failed.failure).toEqual({ stderr: 'fatal: refused', exitCode: 128 });
      expect(WORKTREE_FILE_LIMIT).toBe(20_000);
    } finally { done(); }
  });

  it('reads two files of different sizes as modified without reading them', async () => {
    const { theirs, ours, git, done } = sides();
    try {
      writeFileSync(join(theirs, 'a.ts'), 'one\n');
      writeFileSync(join(ours, 'a.ts'), 'longer\n');
      // Unreadable on both sides: only their sizes can say they differ.
      chmodSync(join(theirs, 'a.ts'), 0o000);
      chmodSync(join(ours, 'a.ts'), 0o000);
      expect(await worktreeDiff(git, ours, theirs, undefined, new WorktreeHashes())).toEqual([{ status: 'M', path: 'a.ts' }]);
    } finally { done(); }
  });

  it('hashes again a file replaced under the same size and modification time, and drops a gone file\'s hash', async () => {
    const { base, theirs, ours, git, done } = sides();
    try {
      for (const dir of [theirs, ours]) { writeFileSync(join(dir, 'x.ts'), 'aaaa'); writeFileSync(join(dir, 'y.ts'), 'same'); }
      const hashes = new WorktreeHashes();
      expect(await worktreeDiff(git, ours, theirs, undefined, hashes)).toEqual([]);
      expect(hashes.size).toBe(4);
      // A new inode with the old size and times: only the inode and change time tell it apart.
      const { mtime, atime } = statSync(join(ours, 'x.ts'));
      writeFileSync(join(base, 'swap'), 'bbbb');
      utimesSync(join(base, 'swap'), atime, mtime);
      renameSync(join(base, 'swap'), join(ours, 'x.ts'));
      rmSync(join(theirs, 'y.ts'));
      expect(await worktreeDiff(git, ours, theirs, undefined, hashes)).toEqual([{ status: 'M', path: 'x.ts' }, { status: 'A', path: 'y.ts' }]);
      expect(hashes.size).toBe(2);
    } finally { done(); }
  });

  it('compares a symbolic link by its target path, and never the file behind it', async () => {
    const { base, theirs, ours, git, done } = sides();
    try {
      for (const name of ['one', 'two']) writeFileSync(join(base, name), 'same\n');
      mkdirSync(join(base, 'folder'));
      const both = (name, there, here) => { symlinkSync(there, join(theirs, name)); symlinkSync(here, join(ours, name)); };
      // Other targets with the same contents, and one target that has other contents in each worktree.
      both('other', '../one', '../two');
      both('real', 'text', 'text');
      writeFileSync(join(theirs, 'text'), 'text there');
      writeFileSync(join(ours, 'text'), 'text here!');
      both('folder', '../folder', '../folder');
      both('latin', Buffer.from('m\xe9', 'latin1'), Buffer.from('m\xe8', 'latin1'));
      symlinkSync('../nowhere', join(ours, 'new'));
      symlinkSync('../folder', join(theirs, 'gone'));
      // A file that holds the link's text is not the link.
      symlinkSync('text', join(theirs, 'kind'));
      writeFileSync(join(ours, 'kind'), 'text');
      const latin = process.platform === 'linux' ? [{ status: 'M', path: 'latin' }] : [];
      expect(await worktreeDiff(git, ours, theirs, undefined, new WorktreeHashes())).toEqual([
        { status: 'D', path: 'gone' }, { status: 'M', path: 'kind' }, ...latin, { status: 'A', path: 'new' },
        { status: 'M', path: 'other' }, { status: 'M', path: 'text' }]);
      // Behind a folder that is a link out of the worktree git has no file, tracked or not.
      writeFileSync(join(base, 'folder', 'a.ts'), 'outside\n');
      git.listed = ['folder/a.ts'];
      rmSync(join(theirs, 'folder'));
      mkdirSync(join(theirs, 'folder'));
      writeFileSync(join(theirs, 'folder', 'a.ts'), 'outside\n');
      expect(await worktreeDiff(git, ours, theirs, undefined, new WorktreeHashes())).toEqual([{ status: 'D', path: 'folder/a.ts' }]);
    } finally { done(); }
  });

  const menus = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).contributes.menus;
  const when = (menu, command) => menus[menu].find((item) => item.command === command).when;

  it('is offered on folders and Changes rows wherever Compare with Branch or Tag… is', () => {
    for (const menu of ['gongjubao.explorerGit', 'webview/context']) {
      expect(when(menu, 'gongjubao.compareWithWorktree'), menu).toBe(when(menu, 'gongjubao.compareWithBranch'));
    }
  });

  it('lists each side from disk: tracked and untracked files, ignored ones out, the folder as a plain pathspec', () => {
    // Plain: the executor's GIT_LITERAL_PATHSPECS=1 reads `:(literal)` as part of the name.
    expect(worktreeFilesArgs('a b')).toEqual(['ls-files', '-c', '-o', '--exclude-standard', '-z', '--', 'a b']);
    expect(worktreeFilesArgs()).toEqual(['ls-files', '-c', '-o', '--exclude-standard', '-z', '--']);
    // Measured on git 2.56: a deleted tracked file is still listed (the stat leaves it out), each path once.
    expect(parseWorktreeFiles('a b/new.txt\0a b/gone.txt\0a b/t.txt\0a b/t.txt\0')).toEqual(['a b/new.txt', 'a b/gone.txt', 'a b/t.txt']);
  });

  it('reads only there as deleted, only here as added, different contents as modified, in path order', () => {
    const theirs = new Map([['src/same.ts', 'h1'], ['src/changed.ts', 'h2'], ['src/gone.ts', 'h3']]);
    const ours = new Map([['src/same.ts', 'h1'], ['src/changed.ts', 'h9'], ['src/new.ts', 'h4']]);
    expect(worktreeChanges(theirs, ours)).toEqual([
      { status: 'M', path: 'src/changed.ts' }, { status: 'D', path: 'src/gone.ts' }, { status: 'A', path: 'src/new.ts' },
    ]);
    expect(worktreeChanges(new Map(), new Map())).toEqual([]);
  });

  it('keeps a worktree\'s root apart from a ref of the same name, and offers no Change Ref… on it', () => {
    const base = { root: '/w/main', ref: 'other', folder: 'src', files: [] };
    expect(comparisonId({ ...base, worktree: '/w/other' })).not.toBe(comparisonId(base));
    expect(comparisonId({ ...base, worktree: '/w/other' })).not.toBe(comparisonId({ ...base, worktree: '/x/other' }));
    const changeRef = new RegExp(when('webview/context', 'gongjubao.compare.changeRef').match(/=~ \/(.*)\/$/)[1]);
    const widen = new RegExp(when('webview/context', 'gongjubao.compare.widen').match(/=~ \/(.*)\/$/)[1]);
    expect(['compareRoot', 'compareRoot.folder'].every((value) => changeRef.test(value))).toBe(true);
    expect(['compareRoot.worktree', 'compareRoot.worktree.folder'].some((value) => changeRef.test(value))).toBe(false);
    expect(['compareRoot.folder', 'compareRoot.worktree.folder'].every((value) => widen.test(value))).toBe(true);
    expect(['compareRoot', 'compareRoot.worktree'].some((value) => widen.test(value))).toBe(false);
  });
});
