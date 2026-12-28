/**
 * The rewrite guard and recovery points — UT-RWR-060, UT-RWR-063.
 *
 * REQ-RWR-060 asks for a truth table across commit × branch × pushed state, and that is
 * what the first describe is.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mayRewrite, REWRITE_ACTIONS,
  cannotDuring, notInCurrentBranch, hasParents, branchIsProtected, alreadyPushed, treeIsDirty, mergeAbove,
  onHeadArgs,
} from '../src/core/rewrite/guard.ts';
import {
  snapshotArgs, parseSnapshot, movedRefs, restoreArgsFor, moveCheckedOut,
  restoreOffer, restoreRefused, RESTORE_ACTION, droppedByRestoreArgs, restoreConfirmation, restoreElsewhere,
} from '../src/core/rewrite/recovery.ts';
import { trackedStatusArgs, rebaseDirt, REBASE_STATUS_ARGS, SUBMODULE_RECURSE_ARGS } from '../src/core/stash/stash.ts';
import { submodulePointerStaged } from '../src/core/rewrite/guard.ts';
import { render } from './render.mjs';
import { message } from '../src/core/l10n/message.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const clean = {
  abbreviated: 'abc1234',
  branch: 'feature/x',
  parents: 1,
  onCurrentBranch: true,
  pushed: false,
  protectedPatterns: ['main', 'release/*'],
  operation: 'none',
  dirty: false,
};
const ids = Object.keys(REWRITE_ACTIONS);

/** @covers REQ-RWR-060 */
describe('UT-RWR-060 — one predicate, consulted by every rewriting command', () => {
  it('asks git whether the commit is on the current branch, at the command, for the guard and Push All up to Here', () => {
    // Without this the guard was told `onCurrentBranch: true`, and pushUpTo checked nothing, so only the Log menu
    // kept a commit of another branch out.
    expect(onHeadArgs('a'.repeat(40))).toEqual(['merge-base', '--is-ancestor', '--end-of-options', 'a'.repeat(40), 'HEAD']);
    const operations = readFileSync(join(ROOT, 'src', 'rewrite', 'operations.ts'), 'utf8');
    // `guardAllows` and Drop's check before its confirmation both read the guard's context here.
    const guard = operations.slice(operations.indexOf('private async guardContext('));
    expect(guard.slice(0, guard.indexOf('mergesAbove:'))).toMatch(/onCurrentBranch: await onCurrentBranch\(this\.repositories\.git, target, hash\)/);
    const allows = operations.slice(operations.indexOf('private async guardAllows('));
    expect(allows.slice(0, allows.indexOf('mayRewrite('))).toContain('await this.guardContext(action, target, hash, oldest)');
    expect(operations).not.toMatch(/onCurrentBranch: true/);
    const push = readFileSync(join(ROOT, 'src', 'sync', 'push.ts'), 'utf8');
    const upTo = push.slice(push.indexOf('async pushUpTo('));
    expect(upTo.indexOf('onCurrentBranch(')).toBeGreaterThan(0);
    expect(upTo.indexOf('onCurrentBranch(')).toBeLessThan(upTo.indexOf('this.review('));
    for (const action of ['interactiveRebase', 'rewordHead', 'reword', 'drop', 'modify', 'undo']) {
      expect(render(mayRewrite(REWRITE_ACTIONS[action], { ...clean, onCurrentBranch: false }).reason), action).toBe('Commit abc1234 is not in the current branch');
    }
  });

  it('allows every rewriting action on an unprotected, unpushed, current commit', () => {
    for (const id of ids) {
      expect(mayRewrite(REWRITE_ACTIONS[id], clean), id).toEqual({ allowed: true });
    }
  });

  it('disables all seven in one change when the branch becomes protected', () => {
    // REQ-RWR-060's acceptance, verbatim: "Adding a branch to the protected list disables
    // Drop, Undo Commit, Reword, Squash, Fixup, Reset (non-soft) and Interactive Rebase
    // for commits on it, **in one change**." The one change is the context below. If any
    // command had its own check, one change would not be enough — which is what this test
    // exists to prove.
    const onMain = { ...clean, branch: 'main' };
    // The seven, with Reword split by where the commit is, Extract/Drop Selected beside them and Modify.
    expect(ids).toHaveLength(10);
    for (const id of ids) {
      const verdict = mayRewrite(REWRITE_ACTIONS[id], onMain);
      expect(verdict.allowed, id).toBe(false);
      expect(render(verdict.reason), id).toContain('main is protected');
    }
  });

  it('matches a protected pattern, not only a literal name', () => {
    expect(mayRewrite(REWRITE_ACTIONS.drop, { ...clean, branch: 'release/2.1' }).allowed).toBe(false);
    expect(mayRewrite(REWRITE_ACTIONS.drop, { ...clean, branch: 'releases' }).allowed).toBe(true);
  });

  it('refuses a commit already on the upstream, listed or not', () => {
    // The protected list exists because published history is the hazard. A commit that is
    // already pushed is the same hazard whether or not anyone remembered to list it.
    const verdict = mayRewrite(REWRITE_ACTIONS.reword, { ...clean, pushed: true });
    expect(verdict.allowed).toBe(false);
    expect(render(verdict.reason)).toContain('already on the upstream');
  });

  it('reports the operation first, because that is what the user can act on', () => {
    // Mid-rebase *and* on a protected branch: the rebase can be finished or aborted now;
    // the protection cannot be acted on at all. Reporting the least specific reason first
    // sends people to fix the wrong thing.
    const stuck = { ...clean, branch: 'main', operation: 'rebase', dirty: true };
    expect(mayRewrite(REWRITE_ACTIONS.drop, stuck).reason).toEqual(cannotDuring('Drop Commits', 'rebase'));
  });

  it('refuses during each of the four operations REQ-RWR-061 names', () => {
    for (const operation of ['merge', 'rebase', 'cherry-pick', 'revert']) {
      const verdict = mayRewrite(REWRITE_ACTIONS.fixup, { ...clean, operation });
      expect(verdict.allowed, operation).toBe(false);
      expect(render(verdict.reason), operation).toBe(`Cannot Fixup… during ${operation}`);
    }
  });

  it('does not treat a bisect as a rewrite-blocking operation', () => {
    // REQ-RWR-061 names four, and a bisect is not one of them: it does not hold a
    // half-applied commit the way those do.
    expect(mayRewrite(REWRITE_ACTIONS.fixup, { ...clean, operation: 'bisect' })).toEqual({ allowed: true });
  });

  it('offers to stash for a dirty tree, and only for that', () => {
    // REQ-RWR-062: "MUST check first and offer to stash, rather than starting and failing
    // halfway." It is the one refusal the extension can clear on the user's behalf.
    const dirty = mayRewrite(REWRITE_ACTIONS.drop, { ...clean, dirty: true });
    expect(dirty).toEqual({ allowed: false, reason: treeIsDirty('Drop Commits'), remedy: 'stash' });
    // Rewording HEAD (`commit --amend --only`) does not need a clean tree; an older commit, a
    // partial rewrite and a fold do (D1: their failure used to be recovered with --force), whatever
    // rebase.autoStash says.
    expect(mayRewrite(REWRITE_ACTIONS.rewordHead, { ...clean, dirty: true })).toEqual({ allowed: true });
    for (const id of ['reword', 'partial', 'squash', 'fixup']) {
      expect(mayRewrite(REWRITE_ACTIONS[id], { ...clean, dirty: true, autoStash: true }).allowed, id).toBe(false);
    }
    // And no other refusal claims a remedy it cannot perform.
    expect(mayRewrite(REWRITE_ACTIONS.drop, { ...clean, branch: 'main' }).remedy).toBeNull();
  });

  it('refuses a commit off the current branch where the action needs it', () => {
    const verdict = mayRewrite(REWRITE_ACTIONS.undo, { ...clean, onCurrentBranch: false });
    // **`allowed` first, and it used to be missing.** `CI-TST-007` flipped this literal from
    // `false` to `true` and the case still passed: it asserted the *reason* the rewrite was
    // refused and never that it was refused. A predicate that hands back a refusal message
    // beside `allowed: true` is a predicate every caller waves through.
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toEqual(notInCurrentBranch('abc1234'));
    // Fixup does not require it, so the same context allows it.
    expect(mayRewrite(REWRITE_ACTIONS.fixup, { ...clean, onCurrentBranch: false })).toEqual({ allowed: true });
  });

  it('refuses a merge where the action is meaningless on one', () => {
    const verdict = mayRewrite(REWRITE_ACTIONS.fixup, { ...clean, parents: 2 });
    // See above: the same missing assertion, found the same way.
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toEqual(hasParents('abc1234', 2));
    // Drop works on a merge, so it is not blanket.
    expect(mayRewrite(REWRITE_ACTIONS.drop, { ...clean, parents: 2 })).toEqual({ allowed: true });
  });

  it('refuses a replay that would flatten a merge above the commit', () => {
    for (const id of ['drop', 'reword', 'partial', 'squash', 'fixup', 'interactiveRebase']) {
      const verdict = mayRewrite(REWRITE_ACTIONS[id], { ...clean, mergesAbove: 1 });
      expect(verdict.reason, id).toEqual(mergeAbove(REWRITE_ACTIONS[id].title, 'abc1234'));
    }
    // Rewording HEAD, Undo and Reset replay nothing.
    for (const id of ['rewordHead', 'undo', 'reset']) {
      expect(mayRewrite(REWRITE_ACTIONS[id], { ...clean, mergesAbove: 1 }), id).toEqual({ allowed: true });
    }
  });

  it('phrases every refusal with the action it refused', () => {
    // A message that does not name what was refused makes the user guess which of the
    // seven greyed items it was about.
    for (const id of ids) {
      const verdict = mayRewrite(REWRITE_ACTIONS[id], { ...clean, branch: 'main' });
      expect(render(verdict.reason), id).toContain(REWRITE_ACTIONS[id].title);
    }
    expect(render(branchIsProtected('Reset…', 'main'))).toBe('Cannot Reset…: main is protected');
    expect(render(alreadyPushed('Drop', 'abc1234'))).toContain('force others to recover');
    // The other three refusals, rendered rather than only compared to themselves.
    // `expect(verdict.reason).toEqual(notInCurrentBranch(…))` compares a message to the same
    // builder, so it holds just as well when the pattern is empty — `CI-TST-007` emptied all
    // three and nothing turned red. A user reading a blank refusal is told nothing at all.
    expect(render(notInCurrentBranch('abc1234'))).toBe('Commit abc1234 is not in the current branch');
    expect(render(hasParents('abc1234', 2))).toBe('Commit abc1234 has 2 parents');
    expect(render(treeIsDirty('Drop'))).toBe('Drop needs a clean working tree.');
    // The fallback when HEAD is detached is a nested message, not an English literal
    // spliced into a translated sentence.
    expect(render(branchIsProtected('Reset…', message('this branch'))))
      .toBe('Cannot Reset…: this branch is protected');
  });

  it('is the only place the decision is made', () => {
    // REQ-RWR-060: "No command may implement its own check." Asserted structurally — a
    // rewriting adapter that re-derived protection or in-progress state would be a second
    // answer to a question with one.
    const guard = readFileSync(join(ROOT, 'src', 'core', 'rewrite', 'guard.ts'), 'utf8');
    expect(guard).toContain('isProtected');
    expect(guard).toContain("from '../repository/operation'");
  });
});

/** @covers REQ-RWR-063 */
describe('UT-RWR-063 — recovery points, and a Restore that refuses to clobber', () => {
  const before = [
    { ref: 'refs/heads/main', sha: 'a'.repeat(40), checkedOut: true },
    { ref: 'refs/heads/other', sha: 'b'.repeat(40), checkedOut: false },
  ];

  it('reads the snapshot format git actually emits', () => {
    // Measured: `refs/heads/main <sha>`, one record per line. An earlier version asked for
    // `%(refname)%00%(objectname)` and split *records* on the NUL — but the NUL is between
    // the two fields, so every record after the first arrived as `<sha>\nrefs/heads/next`.
    expect(snapshotArgs()).toContain('--format=%(refname) %(objectname)');
    const parsed = parseSnapshot(
      `refs/heads/main ${'a'.repeat(40)}\nrefs/heads/other ${'b'.repeat(40)}\n`,
      'refs/heads/main',
    );
    expect(parsed).toEqual(before);
  });

  it('restores only the refs that moved', () => {
    // A recovery point covering forty branches would offer to "restore" thirty-nine that
    // were never touched, and each is a chance to undo something the operation did not do.
    const after = [
      { ref: 'refs/heads/main', sha: 'c'.repeat(40), checkedOut: true },
      { ref: 'refs/heads/other', sha: 'b'.repeat(40), checkedOut: false },
    ];
    expect(movedRefs(before, after).map((entry) => entry.ref)).toEqual(['refs/heads/main']);
    expect(movedRefs(before, before)).toEqual([]);
    // A ref that is gone moved too, so Restore can recreate it.
    expect(movedRefs(before, after.filter((entry) => entry.ref !== 'refs/heads/main')).map((entry) => entry.ref)).toContain('refs/heads/main');
  });

  it('compares and swaps, so a moved ref is never clobbered', () => {
    // Measured: `git update-ref <ref> <new> <old>` refuses when the ref has moved —
    // "is at <actual> but expected <given>". Without the old value, Restore would discard
    // whatever happened after the recovery point was taken.
    const [cas] = restoreArgsFor(before[1], 'c'.repeat(40));
    expect(cas).toEqual(['update-ref', '--end-of-options', 'refs/heads/other', 'b'.repeat(40), 'c'.repeat(40)]);
  });

  it('moves the checked-out branch by compare-and-swap and a keep-changes two-tree merge, never reset --hard', () => {
    // Measured: `update-ref` on the current branch moved HEAD and left the files alone. The
    // index and tree follow with `read-tree -m -u <from> <to>`, which refuses rather than
    // overwrite a local change; `reset --hard` discarded them.
    const steps = restoreArgsFor(before[0], 'c'.repeat(40));
    expect(steps).toEqual([
      ['update-ref', '--end-of-options', 'refs/heads/main', 'a'.repeat(40), 'c'.repeat(40)],
      ['read-tree', '-m', '-u', '--end-of-options', 'c'.repeat(40), 'a'.repeat(40)],
    ]);
    expect(JSON.stringify(steps)).not.toContain('--hard');
    // Detached: HEAD itself, not what it points at.
    expect(moveCheckedOut('HEAD', 'f'.repeat(40), 'e'.repeat(40)).steps[0]).toEqual(['update-ref', '--no-deref', '--end-of-options', 'HEAD', 'e'.repeat(40), 'f'.repeat(40)]);
    expect(moveCheckedOut('refs/heads/main', 'f'.repeat(40), 'e'.repeat(40)).undo).toEqual(['update-ref', '--end-of-options', 'refs/heads/main', 'f'.repeat(40), 'e'.repeat(40)]);
  });

  it('says what Restore will do, and what it refused', () => {
    const point = { action: 'Interactive rebase', takenAt: 0, refs: before };
    expect(render(restoreOffer(point, [before[0]]))).toContain('main to aaaaaaaa');
    expect(render(restoreOffer(point, before))).toContain('2 branches');
    expect(RESTORE_ACTION).toBe('Restore');
    // A Restore that silently does nothing is worse than one that refuses, because the
    // user believes their work is back.
    const refused = render(restoreRefused('refs/heads/main', 'a'.repeat(40), 'c'.repeat(40)));
    expect(refused).toContain('has moved');
    expect(refused).toContain('Nothing was changed');
  });
  it('lists the commits a Restore of the checked-out branch takes off it, and asks first, naming the branch, target and count', () => {
    const [from, to] = ['f'.repeat(40), 'a'.repeat(40)];
    // What `from` has that `to` does not: the commits that leave the branch. Revisions after
    // `--end-of-options`, then `--`, so neither can be read as an option or a path.
    expect(droppedByRestoreArgs(from, to)).toEqual(['log', '--format=%h%x00%s', '-z', '--max-count=11', '--end-of-options', `${to}..${from}`, '--']);
    expect(render(restoreConfirmation('refs/heads/main', to, []))).toBe('Restore main to aaaaaaaa? Uncommitted changes are kept; if one is in the way, nothing is changed.');
    expect(render(restoreConfirmation('refs/heads/main', to, ['f1 one']))).toBe('Restore main to aaaaaaaa? 1 commit leaves the branch (listed below; the reflog keeps it for a while). Uncommitted changes are kept; if one is in the way, nothing is changed.');
    expect(render(restoreConfirmation('HEAD', to, ['f1 one', 'f2 two']))).toMatch(/^Restore HEAD to aaaaaaaa\? 2 commits leave the branch \(listed below; the reflog keeps them for a while\)/);
    // The log stops at 11 (`--max-count=11`), so 11 lines mean more than the 10 listed, never "11 commits" (cova fix).
    const eleven = Array.from({ length: 11 }, (_, n) => `f${n} c${n}`);
    expect(render(restoreConfirmation('refs/heads/main', to, eleven.slice(0, 10)))).toMatch(/^Restore main to aaaaaaaa\? 10 commits leave the branch/);
    expect(render(restoreConfirmation('refs/heads/main', to, eleven))).toBe('Restore main to aaaaaaaa? More than 10 commits leave the branch (the first 10 are listed below; the reflog keeps them for a while). Uncommitted changes are kept; if one is in the way, nothing is changed.');
  });

  it('refuses a Restore once HEAD left the recorded branch, saying where HEAD is, detached included', () => {
    const elsewhere = render(restoreElsewhere('refs/heads/main', 'refs/heads/other'));
    expect(elsewhere).toBe('main was recorded, but HEAD is now other. Restoring would move the wrong branch, so nothing was changed.');
    expect(render(restoreElsewhere('refs/heads/main', null))).toMatch(/^main was recorded, but HEAD is now detached\..*nothing was changed\.$/);
  });
});

/** @covers REQ-RWR-061 */
describe('UT-RWR-061 — the operation gate is on the action, not the repository alone', () => {
  it('does not refuse a non-rewriting action mid-operation', () => {
    // REQ-RWR-061 says "No **rewriting** operation may start while a merge, rebase,
    // cherry-pick or revert is in progress." An earlier version of the guard tested only
    // the operation, and the commit menu — which routes every item through it — produced
    // "Cannot Copy Revision Number during rebase". Copying a hash is safe at any time, and
    // a refusal that is obviously wrong teaches the user to stop reading the reasons.
    const readOnly = { title: 'Copy Revision Number', rewritesHistory: false };
    for (const operation of ['merge', 'rebase', 'cherry-pick', 'revert']) {
      expect(mayRewrite(readOnly, { ...clean, operation }), operation).toEqual({ allowed: true });
    }
  });

  it('still refuses a rewriting action in the same state', () => {
    // The control: without this the test above would pass on a guard that refused nothing.
    for (const operation of ['merge', 'rebase', 'cherry-pick', 'revert']) {
      expect(mayRewrite(REWRITE_ACTIONS.drop, { ...clean, operation }).allowed, operation).toBe(false);
    }
  });
});

/** @covers REQ-RWR-062 */
describe('UT-RWR-062 — a dirty tree is always offered Stash and Continue, which keeps the staging', () => {
  it('offers to stash for Interactive Rebase and Drop even with rebase.autoStash on (#173 13A)', () => {
    // Measured on git 2.56: with `rebase.autoStash` on, git's autostash brings the changes back
    // all unstaged, so what was staged is lost. Stash and Continue pops with `--index` and keeps it,
    // so the guard offers it whatever the setting says; the rebase itself runs `--no-autostash`.
    for (const autoStash of [true, false]) {
      const dirty = { ...clean, dirty: true, autoStash };
      expect(mayRewrite(REWRITE_ACTIONS.interactiveRebase, dirty), String(autoStash))
        .toEqual({ allowed: false, reason: treeIsDirty('Interactively Rebase from Here…'), remedy: 'stash' });
      expect(mayRewrite(REWRITE_ACTIONS.drop, dirty), String(autoStash))
        .toEqual({ allowed: false, reason: treeIsDirty('Drop Commits'), remedy: 'stash' });
    }
  });

  it('leaves submodules out of the dirty probe only for what git runs as a rebase', () => {
    // git's rebase checks a clean tree with submodules ignored (measured 2.25 and 2.56: a submodule's own change and an
    // unstaged pointer rebase untouched), so a probe that counted them offered a Stash and Continue that stashes nothing.
    const viaRebase = ids.filter((id) => 'viaRebase' in REWRITE_ACTIONS[id]);
    expect(viaRebase.sort()).toEqual(['drop', 'interactiveRebase', 'modify']);
    expect(REBASE_STATUS_ARGS).toEqual(['status', '--porcelain=v2', '-z', '--untracked-files=no', '--ignore-submodules=none']);
    expect(SUBMODULE_RECURSE_ARGS).toEqual(['config', '--bool', '--get', 'submodule.recurse']);
    // The control: the others (a checkout or a reset, not a rebase) still count a dirty submodule.
    expect(trackedStatusArgs()).not.toContain('--ignore-submodules=all');
  });

  it('refuses a staged submodule pointer or a typechange, and counts every submodule with submodule.recurse', () => {
    // Measured with REBASE_STATUS_ARGS on git 2.25 and 2.56.
    const line = (xy, sub, path, modes = '160000 160000 160000') => `1 ${xy} ${sub} ${modes} ${'a'.repeat(40)} ${'b'.repeat(40)} ${path}`;
    const status = (...lines) => lines.map((each) => `${each}\0`).join('');
    const content = line('.M', 'S.M.', 'sub');
    const unstagedPointer = line('.M', 'SC..', 'sub');
    const staged = line('M.', 'S...', 'lib/my sub');
    const typechange = line('.T', 'S...', 'sub', '160000 160000 100644');
    const removed = line('D.', 'S...', 'sub', '160000 000000 000000');
    const file = line('.M', 'N...', 'a.txt', '100644 100644 100644');
    const renamed = `2 R. N... 100644 100644 100644 ${'a'.repeat(40)} ${'a'.repeat(40)} R100 new.txt\0old.txt\0`;
    expect(rebaseDirt('', false)).toEqual({ dirty: false, pointers: [] });
    expect(rebaseDirt(null, false)).toEqual({ dirty: true, pointers: [] });
    expect(rebaseDirt(status(content, unstagedPointer), false)).toEqual({ dirty: false, pointers: [] });
    expect(rebaseDirt(status(file), false)).toEqual({ dirty: true, pointers: [] });
    expect(rebaseDirt(renamed, false)).toEqual({ dirty: true, pointers: [] });
    expect(rebaseDirt(status(staged), false)).toEqual({ dirty: true, pointers: ['lib/my sub'] });
    expect(rebaseDirt(status(typechange, file), false)).toEqual({ dirty: true, pointers: ['sub'] });
    expect(rebaseDirt(status(removed), false)).toEqual({ dirty: true, pointers: ['sub'] });
    // With submodule.recurse, a submodule's own change counts (git 2.25-2.29 delete its files otherwise).
    expect(rebaseDirt(status(content), true)).toEqual({ dirty: true, pointers: [] });
    expect(render(submodulePointerStaged('Drop Commits', ['sub'])))
      .toBe('Drop Commits was not started: sub is a submodule whose pointer is staged or which a file replaced. A rebase would stop on it, and a stash cannot set it aside. Commit or unstage the submodule pointer first.');
  });

  it('allows them on a clean tree, so the refusal above is the dirty tree\'s', () => {
    // The control: a guard that refused everything would pass the test above.
    expect(mayRewrite(REWRITE_ACTIONS.interactiveRebase, clean)).toEqual({ allowed: true });
    expect(mayRewrite(REWRITE_ACTIONS.drop, clean)).toEqual({ allowed: true });
  });
});
