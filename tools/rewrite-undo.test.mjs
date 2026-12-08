import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { COMMIT_MENU } from '../src/core/log/commit-menu.ts';
import { RESET_MODES, resetMode, resetArgs, priorHeadArgs, hardResetWarning, resetNotification } from '../src/core/rewrite/reset.ts';
import {
  undoRefusal, undoArgs, undoNotification,
} from '../src/core/rewrite/undo.ts';
import {
  dropConfirmation, contiguousRange, dropRangeArgs, dropReachesRoot, dropNotification, firstParentLine, selectedMerge,
} from '../src/core/rewrite/drop.ts';
import { resolveNls } from './manifest.mjs';
import { render } from './render.mjs';

const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const undoable = {
  hash: head, abbreviated: 'aaaaaaa', head, branch: 'feature',
  protectedPatterns: ['main'], pushed: false, parents: 1,
};

/** @covers REQ-RWR-010 */
describe('UT-RWR-010 — four reset modes, each stating its consequence', () => {
  it('offers exactly Soft, Mixed, Hard and Keep', () => {
    expect(RESET_MODES.map((mode) => mode.id)).toEqual(['soft', 'mixed', 'hard', 'keep']);
  });

  it('gives every mode a consequence, because the requirement says the UI must state it', () => {
    // Not `toBeTruthy` on the array: that passes when a mode is added with an empty string.
    for (const mode of RESET_MODES) {
      expect(mode.consequence.length, mode.id).toBeGreaterThan(20);
      expect(mode.consequence, mode.id).not.toBe('');
    }
  });

  it('quotes the reference implementation verbatim for the three modes §14.2 verified', () => {
    expect(resetMode('mixed').consequence).toBe('Mixed resets index but not working tree');
    expect(resetMode('soft').consequence).toBe('Soft leaves index and working tree, just moves head pointer');
    expect(resetMode('hard').consequence)
      .toBe('Hard resets index and working tree. Changes in the working tree will be lost');
  });

  it('marks only Hard destructive', () => {
    // REQ-RWR-010 requires a *separate* confirmation for Hard. `--keep` refuses rather than
    // discards — measured: exit 128, `error: Entry 'f' not uptodate. Cannot merge.` — so
    // asking twice for it would train the user to click through the one that matters.
    expect(RESET_MODES.filter((mode) => mode.destructive).map((mode) => mode.id)).toEqual(['hard']);
  });

  it('names what is lost rather than asking "are you sure"', () => {
    expect(render(hardResetWarning('abc1234'))).toContain('discard all uncommitted changes');
    expect(render(hardResetWarning('abc1234'))).toContain('abc1234');
  });

  it('builds the argument list with the target straight after the mode and `--` after it (no terminator: git 2.25 to 2.29 refuse it on reset, UT-CI-003; `--`: a target that is also a path is not ambiguous, GI N1 of piv)', () => {
    expect(resetArgs('hard', 'abc1234')).toEqual(['reset', '--hard', 'abc1234', '--']);
    expect(resetArgs('keep', 'abc1234')).toEqual(['reset', '--keep', 'abc1234', '--']);
  });

  it('refuses to build a command for a mode it does not know', () => {
    expect(() => resetMode('nuke')).toThrow(/unknown reset mode/);
  });
});

/** @covers REQ-RWR-011 */
describe('UT-RWR-011 — reset records where HEAD was', () => {
  it('reads the prior HEAD with --verify', () => {
    // `git rev-parse --end-of-options HEAD` echoes the flag on stdout and exits 0, so
    // without --verify the caller stores '--end-of-options' as a SHA and offers to restore
    // to it. Found twice in this project; asserted here so it cannot return.
    expect(priorHeadArgs()).toEqual(['rev-parse', '--verify', '--end-of-options', 'HEAD']);
    expect(priorHeadArgs()).toContain('--verify');
  });

  it('names the prior SHA in the notification', () => {
    const text = render(resetNotification('hard', 'abc1234', 'deadbeefdeadbeefdeadbeef'));
    expect(text).toContain('deadbeef');
    expect(text).toContain('abc1234');
  });
});

/** @covers REQ-RWR-002 */
describe('UT-RWR-002 — Undo returns the changes unstaged', () => {
  it('uses --mixed, which is what leaves them unstaged', () => {
    // Measured: --mixed reports ' M f.txt' with contents intact; --soft reports 'A '/'M '
    // and hands back a staged change nobody asked to stage.
    expect(undoArgs({ hash: head, parents: 1 })).toEqual([
      ['reset', '--mixed', `${head}^`, '--'],
    ]);
  });

  it('deletes the branch for a root commit, then unstages', () => {
    // `<root>^` is fatal — measured: `fatal: ambiguous argument '<sha>^': unknown revision`.
    // And `update-ref -d HEAD` alone leaves every file staged ('A  f.txt'), which REQ-RWR-002
    // forbids, so the bare reset is not optional.
    // And a backup ref first, since deleting the branch deletes its reflog with it.
    // Review 6: dated, so the kept-ref sweep lets it go after 30 days.
    expect(undoArgs({ hash: head, parents: 0 }, 1760000000000)).toEqual([
      ['update-ref', '--end-of-options', `refs/gongjubao/undo/1760000000000-${head}`, head], ['update-ref', '-d', 'HEAD'], ['reset'],
    ]);
  });

  it('says where the changes went', () => {
    expect(render(undoNotification('abc1234'))).toContain('unstaged');
  });
});

/** @covers REQ-RWR-003 */
describe('UT-RWR-003 — Undo is restricted, and every refusal offers a way forward', () => {
  it('allows the tip of an unprotected, unpushed branch', () => {
    // The control. Without it every assertion below passes on a function that refuses
    // everything.
    expect(undoRefusal(undoable)).toBeNull();
  });

  it('refuses an older commit and names the operations that do work', () => {
    const older = { ...undoable, hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', abbreviated: 'bbbbbbb' };
    const reason = render(undoRefusal(older));
    expect(reason).toContain('Drop Commits');
    expect(reason).toContain('Revert Commit');
  });

  it('refuses on a protected branch, naming the branch and recommending Revert', () => {
    // REQ-RWR-003's acceptance, literally: the tooltip names `main` and recommends Revert.
    const reason = render(undoRefusal({ ...undoable, branch: 'main' }));
    expect(reason).toContain('main');
    expect(reason).toContain('Revert Commit');
  });

  it('refuses a pushed commit, recommending Revert', () => {
    const reason = render(undoRefusal({ ...undoable, pushed: true }));
    expect(reason).toContain('Revert Commit');
  });

  it('offers Revert in every refusal it produces', () => {
    // The requirement is "MUST suggest Revert Commit instead" — for all of them, not for
    // the one the test happened to pick.
    const refusals = [
      undoRefusal({ ...undoable, hash: 'cccccccccccccccccccccccccccccccccccccccc' }),
      undoRefusal({ ...undoable, branch: 'main' }),
      undoRefusal({ ...undoable, pushed: true }),
    ];
    expect(refusals.every((reason) => reason !== null)).toBe(true);
    for (const reason of refusals) expect(render(reason)).toContain('Revert Commit');
  });
});

/** @covers REQ-RWR-004 */
describe('UT-RWR-004 — Drop confirms, naming the count and the branch', () => {
  it('names the count and the branch', () => {
    expect(render(dropConfirmation(3, 'feature')))
      .toBe('Do you want to drop 3 commits from the feature branch?');
  });

  it('has a distinct message for detached HEAD', () => {
    expect(render(dropConfirmation(2, null)))
      .toBe('The repository is in the detached HEAD state. Do you want to drop 2 commits?');
    expect(render(dropConfirmation(2, null))).not.toContain('branch?');
  });

  it('agrees with itself about one commit', () => {
    expect(render(dropConfirmation(1, 'feature'))).toContain('1 commit from');
    expect(render(dropConfirmation(1, null))).toContain('1 commit?');
  });
});

/** @covers REQ-RWR-004 */
describe('UT-RWR-004 — Drop works on an unbroken run, and says so when it cannot', () => {
  // Newest first, as `git rev-list --first-parent --parents HEAD` lists it: each with one parent, `a` the root.
  const branch = firstParentLine('e d\nd c\nc b\nb a\na\n');

  it('takes a single commit', () => {
    expect(contiguousRange(branch, ['c'])).toEqual({ newest: 'c', oldest: 'c' });
  });

  it('takes an unbroken run, and orders it by history rather than by clicks', () => {
    // Selected in the order the user happened to click, which says nothing about history.
    expect(contiguousRange(branch, ['c', 'b', 'd'])).toEqual({ newest: 'd', oldest: 'b' });
  });

  it('refuses a selection with a gap', () => {
    // `b` and `d` with `c` left in between: one rebase cannot express that, and dropping
    // them one at a time is wrong rather than slow — the first rebase rewrites `d`, so the
    // second hash no longer exists by the time its turn comes.
    expect(contiguousRange(branch, ['b', 'd'])).toBeNull();
  });

  it('refuses a selection containing a commit this branch does not have', () => {
    // Not a gap — a different question. Dropping the ones we recognise would remove commits
    // the user did not choose.
    expect(contiguousRange(branch, ['c', 'zzz'])).toBeNull();
  });

  it('refuses an empty selection', () => {
    expect(contiguousRange(branch, [])).toBeNull();
  });

  // History: main A - B - M (merging S2 into B) - C - D, side A - S1 - S2, dated so that date
  // order (`rev-list HEAD`) is D C M S2 S1 B A and interleaves the two sides. Read from that order, C, M,
  // S2 looked unbroken, the rebase was `--onto S2^ C`, and B, never selected, left the branch; M alone
  // also took S1 and S2. The branch's own line is first-parent: D C M B A, M with two parents.
  const merged = firstParentLine('D C\nC M\nM B S2\nB A\nA\n');

  it('reads the first-parent line with each commit\'s parent count', () => {
    expect(merged).toEqual([
      { hash: 'D', parents: 1 }, { hash: 'C', parents: 1 }, { hash: 'M', parents: 2 }, { hash: 'B', parents: 1 }, { hash: 'A', parents: 0 },
    ]);
  });

  it('refuses a selection that holds a merge, which would also remove what the merge brought in', () => {
    expect(contiguousRange(merged, ['M'])).toBeNull();
    expect(contiguousRange(merged, ['C', 'M'])).toBeNull();
    expect(selectedMerge(merged, ['C', 'M'])).toBe('M');
    expect(selectedMerge(merged, ['C', 'D'])).toBeUndefined();
  });

  it('refuses a commit that came in through a merge, so nothing unselected below it goes', () => {
    expect(contiguousRange(merged, ['C', 'M', 'S2'])).toBeNull();
    expect(contiguousRange(merged, ['S2'])).toBeNull();
    expect(contiguousRange(merged, ['S1', 'B'])).toBeNull();
  });

  it('still takes an unbroken run of the branch\'s own commits above or below a merge', () => {
    expect(contiguousRange(merged, ['C', 'D'])).toEqual({ newest: 'D', oldest: 'C' });
    expect(contiguousRange(merged, ['B'])).toEqual({ newest: 'B', oldest: 'B' });
  });

  it('builds --onto from the parent of the oldest', () => {
    // Measured: this drops the run and leaves HEAD attached to the branch it started on.
    // `--no-autostash` (#173 13A): git's autostash loses the staging; the guard stashes instead.
    expect(dropRangeArgs({ oldest: 'b', newest: 'd' }))
      .toEqual(['rebase', '--no-autostash', '--onto', 'b^', '--end-of-options', 'd']);
  });

  it('will not try to drop a root commit', () => {
    // A root commit has no `^`; measured, asking for one is
    // `fatal: ambiguous argument '<sha>^': unknown revision`.
    expect(dropReachesRoot({ oldest: 'a', newest: 'c' }, ['a'])).toBe(true);
    expect(dropReachesRoot({ oldest: 'b', newest: 'c' }, ['a'])).toBe(false);
  });

  it('counts what it dropped', () => {
    expect(render(dropNotification(1))).toBe('Dropped 1 commit.');
    expect(render(dropNotification(3))).toBe('Dropped 3 commits.');
  });
});

/** @covers REQ-RWR-001 */
describe('UT-RWR-001 — three operations, three names, not collapsed into one undo', () => {
  // Resolved through `package.nls.json`: REQ-A11Y-020 moved the manifest's user-visible
  // strings into the bundle, so a test asserting a verified *label* has to look it up.
  const manifest = resolveNls(
    JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')),
    JSON.parse(readFileSync(new URL('../package.nls.json', import.meta.url), 'utf8')));
  const titleOf = (id) => manifest.contributes.commands.find((entry) => entry.command === id)?.title;

  it('registers all three with §14.1\'s verified labels', () => {
    // The table in §14.1 gives the label for each. These are the strings a user searches
    // the palette for, so a paraphrase is a defect even when the behaviour is right.
    expect(titleOf('gongjubao.revertCommit')).toBe('Revert Commit');
    expect(titleOf('gongjubao.undoCommit')).toBe('Undo Commit…');
    expect(titleOf('gongjubao.dropCommits')).toBe('Drop Commits');
  });

  it('keeps them three distinct commands', () => {
    // REQ-RWR-001: "MUST NOT collapse them into a single undo." Three ids, three titles,
    // and no two of them equal — the check that would fail if one were aliased to another.
    const ids = ['gongjubao.revertCommit', 'gongjubao.undoCommit', 'gongjubao.dropCommits'];
    expect(new Set(ids).size).toBe(3);
    expect(new Set(ids.map(titleOf)).size).toBe(3);
  });

  it('keeps them three distinct rows in the commit menu', () => {
    const rows = COMMIT_MENU.filter((item) =>
      ['gongjubao.revertCommit', 'gongjubao.undoCommit', 'gongjubao.dropCommits'].includes(item.id));
    expect(rows).toHaveLength(3);
    // Revert rewrites nothing, which is the distinction §14.1 draws and the reason it is
    // the only one of the three offered on a pushed commit.
    expect(rows.find((row) => row.id === 'gongjubao.revertCommit')?.rewrites).toBeUndefined();
    expect(rows.filter((row) => row.rewrites === true)).toHaveLength(2);
  });
});
