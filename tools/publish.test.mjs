/**
 * Publishing part of a branch, and publishing onto one nobody checked out.
 *
 * @covers REQ-SYN-038, REQ-SYN-039
 *
 * Every transcript quoted below was run against git 2.55 before the code that produces it.
 */

import { describe, it, expect } from 'vitest';
import {
  pushUpToRequest, pushUpToRange, nothingToPush,
  addCommitsPlan, cleanupPlan, worktreePath, copiesWarning, conflictReport,
  offerableRemoteBranches,
} from '../src/core/sync/publish.ts';
import { pushArgs } from '../src/core/sync/push.ts';
import { resolveCommitMenu } from '../src/core/log/commit-menu.ts';
import { render } from './render.mjs';

const context = (over = {}) => ({
  selectionCount: 1,
  parents: ['p'],
  onCurrentBranch: true,
  operation: 'none',
  available: new Set(['gongjubao.pushUpToCommit', 'gongjubao.addCommitsToRemoteBranch']),
  branch: 'main',
  pushed: false,
  protectedPatterns: [],
  abbreviated: '497b7e3',
  ...over,
});

const byId = (entries, id) => entries.find((entry) => entry.id === id);

describe('UT-SYN-038 — Push All up to Here…', () => {
  it('sends one commit and its ancestors through the ordinary push path', () => {
    // Measured: `git push origin 497b7e3:refs/heads/main` prints
    // `c56de77..497b7e3  497b7e3 -> main`, the remote-tracking ref moves without a fetch,
    // and the local branch stays at c4. `pushArgs` already spells `source:target`, so this
    // is a refspec and not a second push path — which REQ-SYN-038 asks for by name.
    const request = pushUpToRequest('origin', '497b7e3', 'main');
    expect(request).toEqual({ remote: 'origin', branch: '497b7e3', target: 'refs/heads/main', commit: true });
    expect(pushArgs(request)).toEqual([
      'push', '--progress', '--end-of-options', 'origin', '497b7e3:refs/heads/main',
    ]);
  });

  it('reviews the ancestors the target lacks, not the whole branch', () => {
    // A range, not an argv: `outgoingArgs` already builds REQ-SYN-030's `git log` and this
    // feeds it. The first version returned a full argument vector, passed its test, and was
    // called by nothing — found by the P5 cleanup, which is what that pass is for.
    expect(pushUpToRange('origin/main', '497b7e3')).toBe('origin/main..497b7e3');
  });

  it('is disabled with nothing to send, and says which commit', () => {
    // The common failure, named before it happens: pushing a commit *behind* the target is
    // rejected — "Updates were rejected because the tip of your current branch is behind its
    // remote counterpart" — and the user meets a menu row instead of that hint.
    const entry = byId(resolveCommitMenu(context({ pushed: true })), 'gongjubao.pushUpToCommit');
    expect(entry.enabled).toBe(false);
    expect(render(entry.reason)).toBe('497b7e3 is already on the remote branch, so there is nothing to send.');
    expect(render(nothingToPush('abc1234'))).toContain('abc1234');
  });

  it('is disabled off the current branch, where it would publish another branch\'s history', () => {
    const entry = byId(resolveCommitMenu(context({ onCurrentBranch: false })), 'gongjubao.pushUpToCommit');
    expect(entry.enabled).toBe(false);
    expect(render(entry.reason)).toContain('497b7e3');
  });

  it('is enabled on an unpushed commit of the current branch', () => {
    // The control for the two above: without it they would pass against a row that is always
    // disabled, which is a row nobody can use and a test that cannot tell.
    expect(byId(resolveCommitMenu(context()), 'gongjubao.pushUpToCommit').enabled).toBe(true);
  });

  it('does not refuse a merge commit, or a protected branch', () => {
    // It publishes history rather than rewriting it, so neither rule applies: `mayRewrite`
    // gates both on `rewritesHistory`, and this item does not set it.
    expect(byId(resolveCommitMenu(context({ parents: ['a', 'b'] })), 'gongjubao.pushUpToCommit').enabled).toBe(true);
    expect(byId(resolveCommitMenu(context({ protectedPatterns: ['main'] })), 'gongjubao.pushUpToCommit').enabled).toBe(true);
  });
});

describe('UT-SYN-039 — Add Commits to Remote Branch…', () => {
  const request = {
    worktree: '/storage/publish/x',
    remote: 'origin',
    startPoint: 'origin/feature',
    branch: 'feature',
    commits: ['497b7e3', 'ee8f6b2'],
  };

  it('offers remote branches, and not the symbolic ref that points at one', () => {
    const refs = [
      { name: 'main', ref: 'refs/heads/main' },
      { name: 'origin/HEAD', ref: 'refs/remotes/origin/HEAD' },
      { name: 'origin/main', ref: 'refs/remotes/origin/main' },
      { name: 'origin/feature', ref: 'refs/remotes/origin/feature' },
      { name: 'v1.0', ref: 'refs/tags/v1.0' },
    ];
    // `origin/HEAD` is a symbolic ref pointing at one of the others, so offering it lists the
    // same branch twice under a name that is not a branch. A local branch is excluded because
    // the command's whole point is a branch nobody here has checked out.
    expect(offerableRemoteBranches(refs)).toEqual(['origin/main', 'origin/feature']);
  });

  it('offers nothing when the repository has fetched no branches', () => {
    // The corner case the P5 close recorded as guarded and untested: a repository with a
    // remote and no remote-tracking refs. The command refuses with a message; this is the
    // answer it refuses on, and it is here because the `scratch` fixture always has one.
    expect(offerableRemoteBranches([])).toEqual([]);
    expect(offerableRemoteBranches([{ name: 'main', ref: 'refs/heads/main' }])).toEqual([]);
    expect(offerableRemoteBranches([{ name: 'origin/HEAD', ref: 'refs/remotes/origin/HEAD' }])).toEqual([]);
  });

  it('plans the whole mechanism, in the order it was measured in', () => {
    expect(addCommitsPlan(request).map((step) => [step.kind, step.inWorktree, step.args])).toEqual([
      ['add-worktree', false,
        ['worktree', 'add', '-q', '--detach', '--end-of-options', '/storage/publish/x', 'origin/feature']],
      ['cherry-pick', true, ['cherry-pick', '--end-of-options', '497b7e3', 'ee8f6b2']],
      ['push', true, ['push', '--progress', '--end-of-options', 'origin', 'HEAD:refs/heads/feature']],
    ]);
  });

  it('detaches rather than checking the branch out', () => {
    // Checking `origin/feature` out by name creates a local branch tracking it, and
    // REQ-SYN-039 says this must not touch the user's refs.
    expect(addCommitsPlan(request)[0].args).toContain('--detach');
  });

  it('aborts before it removes, and forces neither', () => {
    // **Found by getting it wrong.** A probe that removed the worktree without aborting was
    // refused — "fatal: … contains modified or untracked files, use --force to delete it".
    // Abort first and both exit 0, which is why REQ-SYN-039 can say no `--force` is needed.
    expect(cleanupPlan('/storage/publish/x').map((step) => [step.kind, step.args])).toEqual([
      ['abort', ['cherry-pick', '--abort']],
      ['remove-worktree', ['worktree', 'remove', '--end-of-options', '/storage/publish/x']],
    ]);
    for (const step of cleanupPlan('/x')) expect(step.args).not.toContain('--force');
  });

  it('puts the worktree under the storage it was given, named as ours', () => {
    const path = worktreePath('/storage/publish', new Date('2026-09-18T10:11:12.345Z'));
    expect(path).toBe('/storage/publish/publish-2026-09-18T10-11-12-345Z');
    // No colons: they are legal on Linux and not on Windows, and this is a path.
    expect(path.slice(1)).not.toContain(':');
  });

  it('says the commits arrive as copies, before the push', () => {
    // Measured: c3 went from 497b7e3 to dfb28a7 and c4 from ee8f6b2 to 5cf5f8b, and both
    // originals were still on `main` afterwards.
    const two = render(copiesWarning(2, 'origin/feature'));
    expect(two).toBe('Copy 2 commits onto origin/feature? The commits that arrive there will be'
      + ' copies with new hashes; the originals stay on your branch.');
    const one = render(copiesWarning(1, 'origin/feature'));
    expect(one).toBe('Copy 1 commit onto origin/feature? The commit that arrives there will be'
      + ' a copy with a new hash; the original stays on your branch.');
  });

  it('names the commit that would not apply, and does not offer to resolve it', () => {
    const report = render(conflictReport('497b7e3', 'origin/feature'));
    expect(report).toContain('497b7e3');
    expect(report).toContain('origin/feature');
    expect(report).toContain('nothing was added');
    // REQ-SYN-039: resolving here would be a merge into a branch the user has not checked
    // out — REQ-CNF-001's conflicts list with none of its context.
    expect(report).toContain('have not checked out');
  });
});
