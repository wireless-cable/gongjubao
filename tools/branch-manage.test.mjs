/**
 * Tags, remotes, worktrees and all-roots — UT-BRN-040 and the parsers.
 *
 * Every id below is claimed by the specific test that asserts it, not by a blanket list
 * here. A file-level `@covers` naming nine requirements satisfies the traceability
 * gate whether or not the assertions underneath it exist — a false green. REQ-BRN-061,
 * which no other test claims, is tagged on the describe that asserts it.
 *
 * Every format below was captured from git 2.55 before the code that reads it was written.
 * IT-BRN-040…071 need a host and belong to tier 2.
 */

import { createPlan } from '../src/core/branches/worktree-create.ts';
import { describe, it, expect } from 'vitest';
import {
  createTagArgs, deleteTagArgs, deleteRemoteTagArgs, pushTagArgs, tagListArgs, parseTags,
  parseRemotes, remotePickItem, addRemoteArgs, renameRemoteArgs, setRemoteUrlArgs, removeRemoteArgs,
  pruneDryRunArgs, pruneArgs, parsePruneDryRun,
  worktreeListArgs, parseWorktrees, removeWorktreeArgs, pruneWorktreesArgs, worktreeLosses,
  worktreeRemovalProblem, nestedKind, nestedCandidates, nestedRefusal, nestedLine, lossySubmoduleLine,
  rootsDiverged, divergenceWarning,
  remoteBranchOf, deleteRemoteBranchArgs, isRemoteDefaultBranch, remoteHeadArgs,
  remoteDefaultRefusal, remoteDeletePrompt, orphanedBy, remoteRefFor,
  distinctWorktreeGroups, worktreeTops, worktreeDescription, worktreeTooltip,
} from '../src/core/branches/manage.ts';
import { render } from './render.mjs';

/** Create's first command, an existing branch, full checkout (`createPlan`'s). */
const addWorktreeArgs = (path, branch) => createPlan({ root: '/w', branch, path, folders: null, nested: [] })[0].args;

/** @covers REQ-BRN-040 */
describe('UT-BRN-040 — creating a tag', () => {
  it('makes a lightweight tag when there is no message', () => {
    // The acceptance, both halves: a message makes it annotated, and omitting one does not.
    expect(createTagArgs({ name: 'v1' })).toEqual(['tag', '--end-of-options', 'v1']);
    expect(createTagArgs({ name: 'v1' })).not.toContain('--annotate');
  });

  it('makes an annotated tag when there is one', () => {
    const argv = createTagArgs({ name: 'v1', message: 'release one' });
    expect(argv).toContain('--annotate');
    expect(argv).toContain('release one');
  });

  it('treats a message of only spaces as no message, as the dialog implies', () => {
    expect(createTagArgs({ name: 'v1', message: '   ' })).not.toContain('--annotate');
  });

  it('tags a commit other than HEAD when one is given', () => {
    expect(createTagArgs({ name: 'v1', commit: 'a1b2c3d' })).toEqual([
      'tag', '--end-of-options', 'v1', 'a1b2c3d',
    ]);
  });

  it('moves an existing tag only when forced', () => {
    expect(createTagArgs({ name: 'v1' })).not.toContain('--force');
    expect(createTagArgs({ name: 'v1', force: true })).toContain('--force');
  });

  it('terminates options before a name that looks like one', () => {
    const argv = createTagArgs({ name: '--upload-pack=/tmp/x' });
    expect(argv.indexOf('--end-of-options')).toBeLessThan(argv.indexOf('--upload-pack=/tmp/x'));
  });
});

/** @covers REQ-BRN-041 */
describe('UT-BRN-041 — deleting and pushing tags', () => {
  it('deletes locally without naming a remote', () => {
    expect(deleteTagArgs('v1')).toEqual(['tag', '--delete', '--end-of-options', 'v1']);
    expect(deleteTagArgs('v1').join(' ')).not.toContain('push');
  });

  it('deletes on a remote as a separate act, by full ref', () => {
    // `push --delete origin v1` is ambiguous when a branch and a tag share a name; the
    // full ref is not.
    expect(deleteRemoteTagArgs('origin', 'v1', 'abc')).toEqual([
      'push', '--force-with-lease=refs/tags/v1:abc', '--delete', '--end-of-options', 'origin', 'refs/tags/v1',
    ]);
    expect(pushTagArgs('origin', 'v1')).toEqual(['push', '--end-of-options', 'origin', 'refs/tags/v1']);
  });
});

/** @covers REQ-BRN-033 */
describe('UT-BRN-033 — deleting a branch on the remote', () => {
  it('maps a remote-tracking ref back to the remote\'s branch through the fetch refspecs', () => {
    const standard = '+refs/heads/*:refs/remotes/origin/*';
    expect(remoteRefFor('refs/remotes/origin/team/foo', standard)).toBe('refs/heads/team/foo');
    // With this refspec origin/team/foo is the remote's foo, not its team/foo.
    expect(remoteRefFor('refs/remotes/origin/team/foo', '+refs/heads/*:refs/remotes/origin/team/*')).toBe('refs/heads/foo');
    // One branch, no glob; a negative refspec and a tag mapping are not branches; nothing maps: null.
    expect(remoteRefFor('refs/remotes/origin/only', 'refs/heads/main:refs/remotes/origin/only')).toBe('refs/heads/main');
    expect(remoteRefFor('refs/remotes/origin/x', '^refs/heads/x\n+refs/tags/*:refs/remotes/origin/*')).toBe(null);
    expect(remoteRefFor('refs/remotes/other/x', standard)).toBe(null);
    // The first that maps, as git reads them in order.
    expect(remoteRefFor('refs/remotes/origin/a', `+refs/heads/b:refs/remotes/origin/a\n${standard}`)).toBe('refs/heads/b');
  });

  it('uses git\'s own deletion, by full ref, and issues no prune', () => {
    // Measured on git 2.55: `git push origin --delete topic` prints `- [deleted] topic`, and
    // `git branch -r` no longer lists `origin/topic` immediately afterwards. A second command
    // here would be one more chance to fail after the destructive half had succeeded.
    expect(deleteRemoteBranchArgs({ remote: 'origin', branch: 'topic' }, 'abc')).toEqual([
      'push', '--force-with-lease=refs/heads/topic:abc', '--delete', '--end-of-options', 'origin', 'refs/heads/topic',
    ]);
    // With no known commit, git deletes nothing that is there.
    expect(deleteRemoteBranchArgs({ remote: 'origin', branch: 'topic' }, '')[1]).toBe('--force-with-lease=refs/heads/topic:');
    expect(deleteRemoteBranchArgs({ remote: 'origin', branch: 'topic' }, 'abc').join(' '))
      .not.toContain('prune');
  });

  it('splits by the known remotes, longest first, not by the first slash', () => {
    // A branch may contain slashes and so may a remote. `origin/feature/x` is `origin` plus
    // `feature/x`, and with a remote actually named `origin/mirror` the first-slash answer is
    // wrong with nothing to say so.
    expect(remoteBranchOf('origin/main', ['origin'])).toEqual({ remote: 'origin', branch: 'main' });
    expect(remoteBranchOf('origin/feature/x', ['origin']))
      .toEqual({ remote: 'origin', branch: 'feature/x' });
    expect(remoteBranchOf('origin/mirror/main', ['origin', 'origin/mirror']))
      .toEqual({ remote: 'origin/mirror', branch: 'main' });
    // Not one of ours, and a bare remote name is not a branch on it.
    expect(remoteBranchOf('upstream/main', ['origin'])).toBe(null);
    expect(remoteBranchOf('origin/', ['origin'])).toBe(null);
    expect(remoteBranchOf('origin', ['origin'])).toBe(null);
  });

  it('refuses the remote\'s default branch before the network call', () => {
    // `refs/remotes/origin/HEAD` is a symbolic ref; measured, it resolves to
    // `refs/remotes/origin/main`. The server refuses the deletion too — "refusing to delete
    // the current branch: refs/heads/main" — and that is a raw error where this is a sentence.
    expect(remoteHeadArgs('origin')).toEqual([
      'symbolic-ref', '--quiet', '--end-of-options', 'refs/remotes/origin/HEAD',
    ]);
    const main = { remote: 'origin', branch: 'main' };
    expect(isRemoteDefaultBranch(main, 'refs/remotes/origin/main')).toBe(true);
    expect(isRemoteDefaultBranch(main, 'refs/remotes/origin/main\n')).toBe(true);
    expect(isRemoteDefaultBranch({ remote: 'origin', branch: 'topic' }, 'refs/remotes/origin/main'))
      .toBe(false);
    // A remote with no recorded HEAD is the ordinary case: `git remote set-head` writes it
    // and nothing runs that for the user. Not knowing is not a reason to refuse.
    expect(isRemoteDefaultBranch(main, null)).toBe(false);
    expect(render(remoteDefaultRefusal(main)))
      .toBe('main is what origin/HEAD points at, so origin will not delete it.'
        + ' Point the remote\'s default branch somewhere else first.');
  });

  it('names both halves, and says there is no restore', () => {
    // REQ-BRN-041's shape, and the sentence it adds: a local delete has REQ-BRN-031's restore
    // behind it and this has nothing.
    const { title, text } = remoteDeletePrompt({ remote: 'origin', branch: 'topic' }, []);
    expect(render(title)).toBe('Delete topic on origin?');
    expect(render(text)).toBe('Everyone who has fetched it keeps their copy, and everyone who has not will never see it. There is no restore for this one.');
  });

  it('says which local branches will be left with a gone upstream', () => {
    // Measured: after `git push origin --delete topic`, a local `topic2` tracking it is still
    // there and reads `[origin/topic: gone]`. The confirmation says so rather than leaving it
    // to be discovered.
    const locals = [
      { name: 'main', upstream: 'origin/main' },
      { name: 'topic2', upstream: 'origin/topic' },
      { name: 'solo', upstream: null },
    ];
    expect(orphanedBy({ remote: 'origin', branch: 'topic' }, locals)).toEqual(['topic2']);
    expect(orphanedBy({ remote: 'origin', branch: 'nothing' }, locals)).toEqual([]);

    const one = render(remoteDeletePrompt({ remote: 'origin', branch: 'topic' }, ['topic2']).text);
    expect(one).toContain('1 branch here will be left tracking a branch that is gone: topic2');
    const two = render(remoteDeletePrompt({ remote: 'origin', branch: 'topic' }, ['a', 'b']).text);
    expect(two).toContain('2 branches here will be left tracking a branch that is gone: a and b');
  });
});

/** @covers REQ-BRN-040 */
describe('UT-BRN-040 — reading the tag list', () => {
  /**
   * DEFECT, pinned rather than fixed — `src/core/branches/manage.ts:53`, and the same one
   * as `branchListArgs`: **`git for-each-ref` has no `-z`**, and git 2.55 answers
   * `error: unknown switch 'z'`, exit 129. `src/branches/manage.ts:73` reads the result
   * through `GitExecutor.records`, which does not throw, so **the tag list is silently
   * empty**. See `IT-BRN-030` in `tests/integration/default/branches.test.ts`.
   *
   * The line that stood here asserted `toContain('-z')` — the defect, pinned.
   */
  it('asks only for tags, and for the fields that tell the two kinds apart', () => {
    const argv = tagListArgs();
    expect(argv[0]).toBe('for-each-ref');
    expect(argv).toContain('refs/tags');
    expect(argv.some((arg) => arg.startsWith('refs/heads'))).toBe(false);
    const format = argv.find((arg) => arg.startsWith('--format='));
    expect(format).toContain('%(objecttype)');
    expect(format).toContain('%(contents:subject)');
  });

  it('tells an annotated tag from a lightweight one', () => {
    // Real output, git 2.55: `v1|tag|annotated one` and `v2|commit|base`.
    const tags = parseTags(['v1', 'tag', 'annotated one', '\nv2', 'commit', 'base', '\n']);
    expect(tags[0]).toEqual({ name: 'v1', annotated: true, message: 'annotated one' });
    expect(tags[1].annotated).toBe(false);
  });

  it('does not present a commit subject as if it were a tag message', () => {
    // `%(contents:subject)` on a lightweight tag returns the *commit's* subject, because
    // the tag has no contents of its own. `base` above is the commit message, and showing
    // it as the tag's would be a confident lie.
    const tags = parseTags(['v2', 'commit', 'base']);
    expect(tags[0].message).toBe('');
  });
});

/** @covers REQ-BRN-050 */
describe('UT-BRN-050 — remotes', () => {
  it('masks a password in the list of Manage Remotes, and keeps the user', () => {
    // A screen share or a screenshot in an issue shows the pick list; the edit box keeps the real URL.
    expect(remotePickItem({ name: 'origin', fetchUrl: 'https://me:tok@h/r.git', pushUrl: 'https://me:tok@h/r.git' }))
      .toEqual({ label: 'origin', description: 'https://me:***@h/r.git' });
    expect(remotePickItem({ name: 'o', fetchUrl: 'https://h/r.git', pushUrl: 'https://ghp_x@h/p.git' }))
      .toEqual({ label: 'o', description: 'https://h/r.git', detail: 'pushes to https://***@h/p.git' });
  });

  it('reads fetch and push URLs separately, because git lets them differ', () => {
    // Real `git remote -v` output, git 2.55.
    const text = [
      'origin\t../rem.git (fetch)',
      'origin\t../rem.git (push)',
      'upstream\thttps://example.com/x.git (fetch)',
      'upstream\thttps://push.example.com/x.git (push)',
    ].join('\n');
    expect(parseRemotes(text)).toEqual([
      { name: 'origin', fetchUrl: '../rem.git', pushUrl: '../rem.git' },
      { name: 'upstream', fetchUrl: 'https://example.com/x.git', pushUrl: 'https://push.example.com/x.git' },
    ]);
  });

  it('reads a URL containing spaces', () => {
    const text = 'origin\t/a path/with spaces.git (fetch)';
    expect(parseRemotes(text)[0].fetchUrl).toBe('/a path/with spaces.git');
  });

  it('ignores anything that is not a remote line', () => {
    expect(parseRemotes('')).toEqual([]);
    expect(parseRemotes('not a remote line')).toEqual([]);
  });

  it('builds each management command with its options terminated, or its names checked where git 2.25 to 2.29 refuse the terminator', () => {
    for (const argv of [
      addRemoteArgs('origin', 'https://x'),
      setRemoteUrlArgs('origin', 'https://x'),
      setRemoteUrlArgs('origin', 'https://x', true),
    ]) {
      expect(argv, argv.join(' ')).toContain('--end-of-options');
    }
    // `remote rename|remove --end-of-options` is a usage error on git 2.25 to 2.29 (UT-CI-003).
    expect(renameRemoteArgs('a', 'b')).toEqual(['remote', 'rename', 'a', 'b']);
    expect(removeRemoteArgs('origin')).toEqual(['remote', 'remove', 'origin']);
    expect(() => removeRemoteArgs('--x')).toThrow(/begins with "-"/);
    expect(setRemoteUrlArgs('origin', 'https://x', true)).toContain('--push');
  });
});

/** @covers REQ-BRN-051 */
describe('UT-BRN-051 — pruning remote-tracking branches', () => {
  it('lists before it removes', () => {
    expect(pruneDryRunArgs('origin')).toContain('--dry-run');
    expect(pruneArgs('origin')).not.toContain('--dry-run');
  });

  it('reads what a prune would remove, from git own output', () => {
    // Real output, git 2.55, on stdout — verified, because a parser reading the wrong
    // stream finds nothing and reports "nothing to prune", which looks like success.
    const stdout = ['Pruning origin', 'URL: ../rem.git', ' * [would prune] origin/doomed'].join('\n');
    expect(parsePruneDryRun(stdout)).toEqual(['origin/doomed']);
  });

  it('finds nothing when there is nothing, rather than mistaking the header', () => {
    expect(parsePruneDryRun('Pruning origin\nURL: ../rem.git')).toEqual([]);
    expect(parsePruneDryRun('')).toEqual([]);
  });
});

/**
 * @covers REQ-BRN-060, REQ-BRN-061, REQ-BRN-063
 *
 * REQ-BRN-061 is claimed here for `addWorktreeArgs` alone — the argv that creates the
 * worktree. Its acceptance is a *directory with that branch checked out*, which is
 * `IT-BRN-061` and is not written: the command prompts twice through input boxes the
 * test host will not answer. Said here rather than left to look covered.
 */
describe('UT-BRN-060 — worktrees', () => {
  // Nested repositories, submodules and plain ones, belong to the worktree
  // they are in; only the top-level folders' repositories are listed, each knowing what it carries.
  it('keeps the top-level repositories and files each nested one under the one it is in', () => {
    const repositories = [
      { root: '/w/app', kind: 'ordinary' },
      { root: '/w/app/vendor/sdk', kind: 'ordinary' },
      { root: '/w/app/lib/proto', kind: 'submodule' },
      { root: '/w/app/vendor/sdk/deep', kind: 'ordinary' },
      { root: '/w/docs', kind: 'ordinary' },
      { root: '/w/application', kind: 'ordinary' },
    ];
    const tops = worktreeTops(repositories);
    expect(tops.map((top) => top.root)).toEqual(['/w/app', '/w/docs', '/w/application']);
    expect(tops[0].nested).toEqual([
      { path: 'vendor/sdk', kind: 'plain' }, { path: 'lib/proto', kind: 'submodule' }, { path: 'vendor/sdk/deep', kind: 'plain' },
    ]);
    expect(tops[2].nested).toEqual([]);
  });

  it('files nested repositories the same with Windows roots: backslashes, and a drive letter in either case', () => {
    const tops = worktreeTops([
      { root: 'C:\\w\\app', kind: 'ordinary' },
      { root: 'c:\\w\\app\\vendor\\sdk', kind: 'ordinary' },
      { root: 'C:\\w\\application', kind: 'ordinary' },
    ]);
    expect(tops.map((top) => top.root)).toEqual(['C:\\w\\app', 'C:\\w\\application']);
    expect(tops[0].nested).toEqual([{ path: 'vendor/sdk', kind: 'plain' }]);
  });

  it('describes a row as its branch, this window and its state; the tooltip names the path and what it carries', () => {
    const tree = { path: '/w/wtpath2', branch: 'bugfix/FDAS-1234', head: 'a'.repeat(40), locked: false, prunable: null };
    expect(render(worktreeDescription(tree, false))).toBe('bugfix/FDAS-1234');
    expect(render(worktreeDescription({ ...tree, branch: null }, true))).toBe('aaaaaaa detached · this window');
    expect(render(worktreeDescription({ ...tree, locked: true, prunable: 'gone' }, false))).toBe('bugfix/FDAS-1234 · locked · prunable — gone');
    const nested = [{ path: 'vendor/sdk', kind: 'plain' }, { path: 'tools/gen', kind: 'plain' }, { path: 'lib/proto', kind: 'submodule' }];
    // Its lines are messages, translated like every other word the view shows.
    expect(worktreeTooltip(tree, nested).map(render)).toEqual([
      '`/w/wtpath2`', 'on `bugfix/FDAS-1234`', 'with `vendor/sdk` and `tools/gen` (nested repositories)', 'and `lib/proto` (submodule)',
    ]);
    expect(worktreeTooltip({ ...tree, branch: null }, [{ path: 'lib/proto', kind: 'submodule' }]).map(render)).toEqual(['`/w/wtpath2`', 'detached', 'with `lib/proto` (submodule)']);
    expect(worktreeTooltip(tree, [...nested, { path: 'x', kind: 'plain' }]).map(render)[2]).toBe('with `vendor/sdk`, `tools/gen`, and `x` (nested repositories)');
  });

  it('lists a set of worktrees once when two open repositories share it', () => {
    const tree = (path) => ({ path, branch: null, head: 'abc', locked: false, prunable: null });
    const groups = [
      { root: '/w/app', label: 'app', worktrees: [tree('/w/app'), tree('/t/app-fix')] },
      { root: '/t/app-fix', label: 'app-fix', worktrees: [tree('/w/app'), tree('/t/app-fix')] },
      { root: '/w/sdk', label: 'sdk', worktrees: [tree('/w/sdk')] },
    ];
    expect(distinctWorktreeGroups(groups).map((group) => group.root)).toEqual(['/w/app', '/w/sdk']);
  });

  // Real `git worktree list --porcelain` output, git 2.55, with both states the
  // requirement asks for.
  const porcelain = [
    'worktree /w/r', 'HEAD 0b52f58', 'branch refs/heads/main', '',
    'worktree /w/wt-gone', 'HEAD 0b52f58', 'detached',
    'prunable gitdir file points to non-existent location', '',
    'worktree /w/wt-x', 'HEAD 0b52f58', 'branch refs/heads/feature/x', 'locked', '',
  ].join('\n');

  it('lists path, branch and state', () => {
    const worktrees = parseWorktrees(porcelain);
    expect(worktrees.map((worktree) => worktree.path)).toEqual(['/w/r', '/w/wt-gone', '/w/wt-x']);
    expect(worktrees[0].branch).toBe('main');
    expect(worktrees[2].branch).toBe('feature/x');
  });

  it('reads detached, locked and prunable', () => {
    const [, gone, locked] = parseWorktrees(porcelain);
    expect(gone.branch).toBe(null);
    expect(gone.prunable).toBe('gitdir file points to non-existent location');
    expect(locked.locked).toBe(true);
    expect(locked.prunable).toBe(null);
  });

  it('reads a listing with no trailing blank line', () => {
    expect(parseWorktrees('worktree /w/r\nHEAD abc\nbranch refs/heads/main')).toHaveLength(1);
  });

  it('builds the commands with options terminated', () => {
    expect(addWorktreeArgs('/w/new', 'feature/x')).toEqual([
      'worktree', 'add', '--end-of-options', '/w/new', 'feature/x',
    ]);
    expect(removeWorktreeArgs('/w/x')).toContain('--end-of-options');
    expect(removeWorktreeArgs('/w/x', true)).toContain('--force');
    expect(pruneWorktreesArgs(true)).toContain('--dry-run');
    expect(worktreeListArgs()).toContain('--porcelain');
  });

  it('names what a delete or a prune loses: ignored files and a commit on no branch', () => {
    const status = ['!! secret.env', '!! build/out.bin', ' M tracked.txt'].join('\0') + '\0';
    const lines = worktreeLosses(status, 'f'.repeat(40)).map((line) => typeof line === 'string' ? line : render(line));
    expect(lines).toEqual([
      `Commit ${'f'.repeat(12)} is on no branch or tag and is lost with the worktree.`,
      '2 ignored files are deleted:', 'secret.env', 'build/out.bin',
    ]);
    // Nothing to name: no ignored file, and a HEAD some branch holds.
    expect(worktreeLosses(' M tracked.txt\0', null)).toEqual([]);
  });

});

/** @covers REQ-BRN-062 */
describe('UT-BRN-062 — the worktree this window has open is never deleted', () => {
  const worktree = (over = {}) => ({
    path: '/w/other', branch: 'x', head: 'abc', locked: false, prunable: null, ...over,
  });

  it('refuses the current one, with an explanation rather than an attempt', () => {
    // Git refuses to remove the *main* worktree but will happily remove a linked one you
    // are standing in, leaving the editor holding a directory that no longer exists.
    const problem = render(worktreeRemovalProblem(worktree({ path: '/w/here' }), '/w/here'));
    expect(problem).toMatch(/this window has open/);
  });

  it('ignores a trailing slash, which is the same directory', () => {
    expect(worktreeRemovalProblem(worktree({ path: '/w/here/' }), '/w/here')).not.toBe(null);
    expect(worktreeRemovalProblem(worktree({ path: '/w/here///' }), '/w/here/')).not.toBe(null);
  });

  it('reads a path with a very long run of slashes in it one time', () => {
    // Such a path comes from a file in `.git/worktrees`. The old pattern read the run again from each slash.
    expect(worktreeRemovalProblem(worktree({ path: `/w${'/'.repeat(200_000)}x` }), '/w/here')).toBe(null);
  });

  it('refuses a locked one and says how to proceed', () => {
    expect(render(worktreeRemovalProblem(worktree({ locked: true }), '/w/here'))).toMatch(/locked/);
    expect(render(worktreeRemovalProblem(worktree({ locked: true, lockReason: 'mine' }), '/w/here'))).toMatch(/locked/);
    // What a window that ended during the fill leaves; nothing else in the window could take it away.
    expect(worktreeRemovalProblem(worktree({ locked: true, lockReason: 'initializing' }), '/w/here')).toBe(null);
  });

  it('allows any other', () => {
    expect(worktreeRemovalProblem(worktree(), '/w/here')).toBe(null);
  });

  // deletenest: git 2.56 deletes an ignored folder whole, a nested repository's work with it, and the status says
  // only `!! ign/`. The repository is named as one, with its changes, never as an ignored file.
  it('names a nested repository as a repository with its changes, not as an ignored file (deletenest)', () => {
    const nested = [
      { path: 'ign/', kind: 'clone', changes: 2, unpushed: 1 },
      { path: 'vendor/wt/', kind: 'worktree', changes: 0, unpushed: 0, owner: '/r/vendor' },
    ];
    const lines = worktreeLosses('!! ign/\0!! vendor/\0', null, undefined, nested).map((line) => typeof line === 'string' ? line : render(line));
    expect(lines).toEqual([
      'ign/ is a repository with 2 changes and 1 commit on no remote.',
      'vendor/wt/ is a worktree of the repository at /r/vendor with no changes.',
      'They are deleted with the worktree; a nested worktree is first removed in its own repository, where its branch stays.',
      '1 ignored file is deleted:', 'vendor/',
    ]);
  });

  it('tells a nested worktree, a repository of its own and a submodule apart (deletenest)', () => {
    expect(nestedKind('/r/.git/worktrees/x', false)).toBe('worktree');
    expect(nestedKind(null, false)).toBe('clone');
    expect(nestedKind('/r/.git/modules/lib', false)).toBe('clone');
    expect(nestedKind('/r/.git/modules/lib', true)).toBe('submodule');
    // Only what status names whole: an ignored or untracked directory, not a file and not a change.
    expect(nestedCandidates('!! ign/\0?? unt/\0!! a.log\0?? b.txt\0 M c\0')).toEqual(['ign/', 'unt/']);
  });

  it('stops a delete that would lose a nested repository\'s work, and lets a clean one through (deletenest)', () => {
    const repo = (kind, changes, unpushed = 0) => ({ path: `${kind}/`, kind, changes, unpushed });
    // A worktree with changes: git refuses it in its own repository; removing the outer one would delete them.
    expect(nestedRefusal([repo('worktree', 1)])).toHaveLength(1);
    expect(nestedRefusal([repo('worktree', 0)])).toEqual([]);
    // A submodule needs `--force`: any change or commit on no remote in it stops the delete.
    expect(nestedRefusal([repo('submodule', 0, 1)])).toHaveLength(1);
    expect(nestedRefusal([repo('submodule', 0)])).toEqual([]);
    // A repository of its own in an ignored folder is the confirm's to name; with a submodule beside it, `--force`.
    expect(nestedRefusal([repo('clone', 2, 1)])).toEqual([]);
    expect(nestedRefusal([repo('clone', 2), repo('submodule', 0)]).map((each) => each.kind)).toEqual(['clone']);
    // A submodule holding only a stash loses it to `--force` too, and says so.
    const stashed = { ...repo('submodule', 0), stashes: 1 };
    expect(nestedRefusal([stashed])).toHaveLength(1);
    expect(render(nestedLine(stashed))).toBe('submodule/ is a submodule with no changes and no commits on no remote. It holds 1 stash.');
    // One git could not read holds unknown work, never none.
    const unread = { ...repo('submodule', 0), unreadable: true };
    expect(nestedRefusal([unread])).toHaveLength(1);
    expect(render(nestedLine(unread))).toBe('submodule/ is a submodule that could not be read, so what it would lose is unknown.');
    expect(render(lossySubmoduleLine('lib/proto', '/s', null, null))).toBe('submodule lib/proto could not be read, so what it would lose is unknown, in /s');
    expect(render(lossySubmoduleLine('lib/proto', '/s', 1, 0))).toBe('submodule lib/proto: 1 commit on no remote and no stashes, in /s');
  });

  // A detached nested worktree's commit is kept in its own repository, and named.
  it('names a detached nested worktree\'s commit with the ref that keeps it', () => {
    const nested = [{ path: 'vendor/wt/', kind: 'worktree', changes: 0, unpushed: 0, owner: '/r/vendor', unreachable: 'a'.repeat(40), kept: 'refs/gongjubao/removed/1-aaaa' }];
    expect(worktreeLosses('', null, undefined, nested).map((line) => typeof line === 'string' ? line : render(line))).toContain(
      'Commit aaaaaaaaaaaa in vendor/wt/ is on no branch or tag. It is kept as refs/gongjubao/removed/1-aaaa in its repository, so `git branch <name> aaaaaaaaaaaa` there brings it back.');
  });
});

/** @covers REQ-BRN-070 */
describe('UT-BRN-070 — acting on every root', () => {
  it('sees no divergence when the roots agree', () => {
    expect(rootsDiverged([
      { label: 'app', branch: 'main' },
      { label: 'sdk', branch: 'main' },
    ])).toBe(false);
  });

  it('sees divergence when one root is elsewhere', () => {
    // The acceptance: three roots on `main` switch together; one on `other` warns first.
    expect(rootsDiverged([
      { label: 'app', branch: 'main' },
      { label: 'sdk', branch: 'other' },
      { label: 'docs', branch: 'main' },
    ])).toBe(true);
  });

  it('counts a detached root as divergent, because it is', () => {
    expect(rootsDiverged([
      { label: 'app', branch: 'main' },
      { label: 'sdk', branch: null },
    ])).toBe(true);
  });

  it('names which root is where, so the warning can be acted on', () => {
    const warning = render(divergenceWarning([
      { label: 'app', branch: 'main' },
      { label: 'sdk', branch: 'other' },
    ]));
    expect(warning).toContain('Branches have diverged');
    expect(warning).toContain('app: main');
    expect(warning).toContain('sdk: other');
  });

  it('names a detached root rather than leaving it blank', () => {
    expect(render(divergenceWarning([{ label: 'app', branch: null }]))).toContain('app: detached');
  });
});

/**
 * Corner cases for the worktree and remote parsers.
 *
 * @covers REQ-BRN-040, REQ-BRN-060, REQ-BRN-063
 *
 * The corner-case list — empty input, one element, unicode and spaces in refs and paths,
 * malformed records — measured against what the tests above already reach. Each case
 * below is a branch otherwise uncovered in `src/core/branches/manage.ts`: the trailing empty
 * record that `-z` always leaves, a `worktree list` line arriving before its header, and
 * a `prunable` line with no reason after it. The first is the same trap the branch-ref
 * parser has a test for and the tag parser did not.
 */
describe('UT-BRN-040 — the tag and worktree parsers on awkward input', () => {
  it('reads no tags from no output', () => {
    expect(parseTags([])).toEqual([]);
  });

  it('ignores the empty trailing record -z always leaves', () => {
    // `git for-each-ref -z` terminates every record, so the last split is always empty.
    // Without the guard this becomes a tag named "".
    expect(parseTags(['v1', 'commit', '', '\n'])).toEqual([
      { name: 'v1', annotated: false, message: '' },
    ]);
  });

  it('keeps a message whole, whatever is in it, and reads no tag that is not one', () => {
    const forged = 'text\x1fv9\x1ftag\x1fforged';
    expect(parseTags(['v1', 'tag', forged, '\nv2', 'tag', '', '\nv3', 'no type', 'x', '\n'])).toEqual([
      { name: 'v1', annotated: true, message: forged }, { name: 'v2', annotated: true, message: '' },
    ]);
  });

  it('keeps a tag name with spaces and non-ASCII characters intact', () => {
    // git permits both: a tag name may hold spaces and any UTF-8, and the field separator
    // is what delimits records, not whitespace.
    const parsed = parseTags(['v1 ürlaub release', 'tag', 'released on a Tuesday']);
    expect(parsed).toEqual([
      { name: 'v1 ürlaub release', annotated: true, message: 'released on a Tuesday' },
    ]);
  });

  it('keeps a multi-word annotation, and drops one a lightweight tag never had', () => {
    // Measured: `%(contents:subject)` on a lightweight tag returns the *commit's* subject.
    expect(parseTags(['v2', 'commit', 'the commit subject'])[0].message).toBe('');
    expect(parseTags(['v2', 'tag', '  padded  '])[0].message).toBe('padded');
  });

  it('reads no worktrees from no output', () => {
    expect(parseWorktrees('')).toEqual([]);
  });

  it('ignores porcelain lines that arrive before any worktree header', () => {
    // Not hypothetical: any preamble git adds to `worktree list --porcelain` lands here,
    // and attaching it to a worktree that does not exist yet would throw.
    expect(parseWorktrees(['HEAD abc123', 'branch refs/heads/main', 'worktree /w/r', 'HEAD def456'].join('\n')))
      .toEqual([{ path: '/w/r', branch: null, head: 'def456', locked: false, prunable: null }]);
  });

  it('reads a bare `prunable` with no reason after it', () => {
    // Measured on git 2.55, both spellings occur: `prunable gitdir file points to
    // non-existent location`, and `prunable` alone. An empty reason shown to the user
    // would be a warning icon with no explanation beside it.
    const [gone] = parseWorktrees(['worktree /w/gone', 'HEAD abc', 'detached', 'prunable'].join('\n'));
    expect(gone.prunable).toBe('prunable');
  });

  it('keeps a worktree path containing spaces and non-ASCII characters', () => {
    const [wt] = parseWorktrees(
      ['worktree /w/my projects/ürlaub', 'HEAD abc', 'branch refs/heads/main'].join('\n'),
    );
    expect(wt.path).toBe('/w/my projects/ürlaub');
    expect(wt.branch).toBe('main');
  });

  it('reads a locked worktree with and without a reason', () => {
    expect(parseWorktrees(['worktree /w/a', 'HEAD a', 'locked'].join('\n'))[0].locked).toBe(true);
    // git's own lock while it checks the files out (`worktree list --porcelain`, git 2.56).
    expect(parseWorktrees(['worktree /w/c', 'HEAD c', 'detached', 'locked initializing', '', ''].join('\0'))[0])
      .toMatchObject({ locked: true, lockReason: 'initializing' });
    expect(parseWorktrees(['worktree /w/b', 'HEAD b', 'locked in use elsewhere'].join('\n'))[0].locked)
      .toBe(true);
  });

  it('prunes for real by default and only lists when asked to', () => {
    // The two argvs are one flag apart, and the wrong one removes git's records for real.
    expect(pruneWorktreesArgs()).toEqual(['worktree', 'prune']);
    expect(pruneWorktreesArgs(false)).toEqual(['worktree', 'prune']);
    expect(pruneWorktreesArgs(true)).toEqual(['worktree', 'prune', '--dry-run', '--verbose']);
  });

  it('removes a worktree without --force unless force was asked for', () => {
    expect(removeWorktreeArgs('/w/a')).toEqual(['worktree', 'remove', '--end-of-options', '/w/a']);
    expect(removeWorktreeArgs('/w/a', false)).not.toContain('--force');
    expect(removeWorktreeArgs('/w/a', true)).toContain('--force');
    expect(removeWorktreeArgs('/w/a', false, true)).toEqual(['worktree', 'remove', '--force', '--force', '--end-of-options', '/w/a']);
  });

  it('terminates options before a path that could look like one', () => {
    // A worktree directory really can be called `--force`; the option guard is what stops
    // git reading it as one.
    const argv = addWorktreeArgs('--force', 'main');
    expect(argv.indexOf('--end-of-options')).toBeLessThan(argv.indexOf('--force'));
  });
});
