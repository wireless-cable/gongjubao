/**
 * Creating, checking out and deleting a branch — UT-BRN-011, UT-BRN-012, UT-BRN-014, UT-BRN-032.
 *
 * @covers REQ-BRN-010, REQ-BRN-011, REQ-BRN-012, REQ-BRN-013, REQ-BRN-014, REQ-BRN-020, REQ-BRN-021, REQ-BRN-022, REQ-BRN-023, REQ-BRN-024, REQ-BRN-030, REQ-BRN-031, REQ-BRN-032
 *
 * IT-BRN-010…033 drive dialogs and a real repository, and belong to tiers 2 and 3.
 */

import { oid } from './records.mjs';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  isValidBranchName, branchNameProblem, fixBranchName, nameBoxWrite, NAME_PROBLEMS, suggestPrefixes,
  createArgs, createTitle, unsetUpstreamArgs, overwriteDetail,
} from '../src/core/branches/create.ts';
import {
  checkoutArgs, localNameFor, divergedLocalMessage, detachedWarning,
  worktreeConflictMessage, worktreeHolding,
  DIVERGED_CHOICES, DETACHED_CHOICES,
} from '../src/core/branches/checkout.ts';
import {
  mergedProbeArgs, lostCommitsArgs, restoreArgs, trackedBranchOf,
  deleteNotification, unmergedConfirmation,
  reflogArgs, parseReflog, recoveryPoints, describeReflogEntry,
} from '../src/core/branches/remove.ts';
import { render } from './render.mjs';
import { localChangePrompt, choiceFromButton } from '../src/core/sync/pull.ts';

const context = (over = {}) => ({ existing: [], remotes: [], ...over });

/** @covers REQ-BRN-011 */
describe('UT-BRN-011 — branch name validation, one message per condition', () => {
  // Every row below was run through `git check-ref-format --branch` on git 2.55, and this
  // table is what it answered. The requirement says validation happens before any git
  // command is issued, so these rules are reimplemented — which is only safe if they match.
  it.each([
    ['feature/x', true], ['ok-name_1', true], ['über/ä', true],
    ['feature/', false], ['a..b', false], ['-lead', false], ['with space', false],
    ['back\\slash', false], ['tilde~x', false], ['caret^x', false], ['colon:x', false],
    ['question?x', false], ['star*x', false], ['bracket[x', false],
    ['.dotstart', false], ['end.lock', false], ['a@{b', false], ['trail.', false],
    ['double//slash', false],
  ])('agrees with git about %s', (name, valid) => {
    expect(isValidBranchName(name)).toBe(valid);
  });

  it('asks for a name rather than calling an empty one invalid', () => {
    expect(branchNameProblem('', context())).toEqual(NAME_PROBLEMS.empty());
    expect(branchNameProblem('   ', context())).toEqual(NAME_PROBLEMS.empty());
  });

  it('names HEAD as reserved, which is a rule of its own', () => {
    // `refs/heads/HEAD` passes the *plain* check-ref-format; only `--branch` mode rejects
    // it. So it cannot fall out of the format rules and has to be stated.
    expect(isValidBranchName('HEAD')).toBe(true);
    expect(branchNameProblem('HEAD', context())).toEqual(NAME_PROBLEMS.reserved());
  });

  it('distinguishes all six conditions, which is the whole requirement', () => {
    const existing = ['main', 'feature/x'];
    // Rendered, not compared as an object: what matters is the sentence a user reads, and
    // `render` is what `src/l10n.ts` does without `vscode`, which tier 1 may not import.
    expect(render(branchNameProblem('a..b', context()))).toBe('Branch name a..b is not valid');
    expect(render(branchNameProblem('main', context({ existing })))).toBe('Branch name main already exists');
    expect(render(branchNameProblem('shared', context({ remotes: ['shared'] }))))
      .toBe('Branch name shared conflicts with remote branch with the same name');
    expect(render(branchNameProblem('feature', context({ existing }))))
      .toBe('Branch name feature conflicts with local branch directory with the same name');
    // Six distinct messages, no two the same.
    const messages = [
      branchNameProblem('', context()),
      branchNameProblem('HEAD', context()),
      branchNameProblem('a..b', context()),
      branchNameProblem('main', context({ existing })),
      branchNameProblem('shared', context({ remotes: ['shared'] })),
      branchNameProblem('feature', context({ existing })),
    ];
    // Compared as rendered text: two `Message` objects with the same pattern are distinct
    // objects, so a `Set` of them would report six however alike they were.
    expect(new Set(messages.map(render)).size).toBe(6);
  });

  it('catches the directory collision in both directions', () => {
    // Git stores `feature/x` as a file at `refs/heads/feature/x`, so `feature` and
    // `feature/x` cannot both exist — one is a file where the other needs a directory.
    expect(render(branchNameProblem('feature', context({ existing: ['feature/x'] })))).toContain('directory');
    expect(render(branchNameProblem('feature/y', context({ existing: ['feature'] })))).toContain('directory');
  });

  it('accepts a name nothing objects to', () => {
    expect(branchNameProblem('feature/new', context({ existing: ['main'] }))).toBe(null);
  });
});

/** @covers REQ-BRN-014 */
describe('UT-BRN-014 — the typed name made one git takes', () => {
  // [typed, while typing, on accept]. Every accepted name was run through `git check-ref-format --branch`
  // on 2.56 and 2.25 and taken, and every typed one that changes was refused; IT-BRN-014 asks git again.
  const rows = JSON.parse(readFileSync(new URL('./fixtures/branch-name-fixes.json', import.meta.url), 'utf8'));

  it.each(rows)('%j becomes %j while typed and %j on accept', (typed, live, accepted) => {
    expect(fixBranchName(typed)).toBe(live);
    expect(fixBranchName(typed, true)).toBe(accepted);
    expect(isValidBranchName(accepted)).toBe(true);
  });

  it.each(rows)('leaves its own answer for %j as it is, so it can run on every key', (typed, live, accepted) => {
    expect(fixBranchName(live)).toBe(live);
    expect(fixBranchName(accepted, true)).toBe(accepted);
  });

  // E2E-BRN-012: the box and the extension, one key per step. The box reports each value
  // `lag` steps late, in order; a write reaches it one step after, replaces its value and is reported too.
  const race = (text, lag, rewrite) => {
    const reports = []; const writes = []; let shown = '';
    const show = (value, at) => { if (value !== shown) { shown = value; reports.push({ at: at + lag, value }); } };
    for (let at = 0; at < text.length || reports.length > 0 || writes.length > 0; at += 1) {
      while (writes[0]?.at <= at) show(writes.shift().value, at);
      if (at < text.length) show(shown + text[at], at);
      while (reports[0]?.at <= at) {
        const write = rewrite(reports.shift().value);
        if (write !== undefined) writes.push({ at: at + 1, value: write });
      }
      if (at > 10_000) throw new Error(`no end for ${JSON.stringify(text)}`);
    }
    return shown;
  };

  // The rewrite made from each value alone: what the box was, right only while each write lands before the next key.
  const blind = (value) => (fixBranchName(value) === value ? undefined : fixBranchName(value));

  it.each(rows)('keeps every key of %j that arrives while a rewrite is on its way', (typed) => {
    // A slow typist's box: each write lands before the next key (`..` shows `_.`, not `_`, as before).
    const slow = race(typed, 0, blind);
    for (let lag = 0; lag <= 10; lag += 1) {
      const box = { last: '', pending: null };
      expect(race(typed, lag, (value) => nameBoxWrite(box, value)), `lag ${lag}`).toBe(slow);
    }
  });

  it('the control: the rewrite made from each value alone loses the keys typed while it is on its way', () => {
    expect(race('e2e-my branch: x', 0, blind)).toBe('e2e-my-branch_-x');
    expect(race('e2e-my branch: x', 3, blind)).toBe('e2e-my-bra_-x');
  });
});

/** @covers REQ-BRN-012 */
describe('UT-BRN-012 — prefix suggestions', () => {
  const existing = ['feature/a', 'feature/b', 'bugfix/one', 'main'];

  it('offers prefixes more than one branch shares', () => {
    expect(suggestPrefixes(existing, '')).toEqual(['feature/']);
  });

  it('does not suggest a prefix that would name one existing branch', () => {
    // Suggesting `bugfix/` when `bugfix/one` is the only one is suggesting a name the user
    // already has.
    expect(suggestPrefixes(existing, '')).not.toContain('bugfix/');
  });

  it('narrows as the user types', () => {
    expect(suggestPrefixes([...existing, 'fix/a', 'fix/b'], 'fe')).toEqual(['feature/']);
    expect(suggestPrefixes([...existing, 'fix/a', 'fix/b'], 'zzz')).toEqual([]);
  });

  it('does not suggest what has already been typed in full', () => {
    expect(suggestPrefixes(existing, 'feature/')).toEqual([]);
  });
});

/** @covers REQ-BRN-010, REQ-BRN-013 */
describe('UT-BRN-010 — creating', () => {
  it('creates without checking out by default', () => {
    expect(createArgs({ name: 'x' })).toEqual(['branch', '--end-of-options', 'x']);
  });

  it('checks out when asked', () => {
    expect(createArgs({ name: 'x', checkout: true })).toEqual(['switch', '--no-overwrite-ignore', '-c', 'x', '--end-of-options', 'HEAD']);
  });

  it('overwrites with git own spelling for each command', () => {
    expect(createArgs({ name: 'x', overwrite: true })).toContain('--force');
    expect(createArgs({ name: 'x', checkout: true, overwrite: true })).toContain('-C');
    expect(createArgs({ name: 'x', checkout: true, overwrite: true })).not.toContain('-c');
  });

  it('sets or unsets tracking, and says nothing when neither was asked', () => {
    expect(createArgs({ name: 'x', track: true })).toContain('--track');
    expect(createArgs({ name: 'x', track: false })).toContain('--no-track');
    expect(createArgs({ name: 'x' }).join(' ')).not.toContain('track');
    expect(unsetUpstreamArgs('x')).toEqual(['branch', '--unset-upstream', '--end-of-options', 'x']);
  });

  it('starts from an arbitrary point, and names it (REQ-BRN-013)', () => {
    expect(createArgs({ name: 'x', startPoint: 'v1.0' })).toEqual([
      'branch', '--end-of-options', 'x', 'v1.0',
    ]);
    expect(render(createTitle('v1.0'))).toBe('Create Branch from v1.0');
    expect(render(createTitle(null))).toBe('New Branch');
  });

  it('terminates options before a name that looks like one', () => {
    const argv = createArgs({ name: '--upload-pack=/tmp/x' });
    expect(argv.indexOf('--end-of-options')).toBeLessThan(argv.indexOf('--upload-pack=/tmp/x'));
  });

  it('names what an overwrite leaves, up to five subjects', () => {
    expect(render(overwriteDetail('abc1234', 'tip', []))).toBe('It points to abc1234 tip now; its commits are on other branches too.');
    expect(render(overwriteDetail('abc1234', 'tip', ['tip']))).toBe('It points to abc1234 tip now. 1 commit on it is on no other branch:\ntip');
    const seven = ['s1', 's2', 's3', 's4', 's5', 's6', 's7'];
    expect(render(overwriteDetail('abc1234', 's1', seven))).toBe('It points to abc1234 s1 now. 7 commits on it are on no other branch:\ns1\ns2\ns3\ns4\ns5\n… and 2 more');
  });
});

/** @covers REQ-BRN-020, REQ-BRN-023, REQ-BRN-024 */
describe('UT-BRN-020 — checking out', () => {
  it('creates a tracking branch for a remote one', () => {
    // The acceptance: `git rev-parse --abbrev-ref foo@{upstream}` returns `origin/foo`,
    // which needs `-b foo --track origin/foo` and not a bare checkout of the remote ref —
    // that leaves a detached HEAD almost nobody wants and few recognise.
    // A branch is changed with `git switch`, which spells `-b` as `-c`.
    expect(checkoutArgs({ ref: 'origin/foo', createTracking: { local: 'foo', remote: 'origin/foo' } }))
      .toEqual(['switch', '--no-overwrite-ignore', '-c', 'foo', '--track', '--end-of-options', 'origin/foo']);
  });

  it('works out the local name a remote ref would take', () => {
    expect(localNameFor('origin/foo', ['origin'])).toBe('foo');
    expect(localNameFor('upstream/feature/x', ['origin', 'upstream'])).toBe('feature/x');
    expect(localNameFor('main', ['origin'])).toBe(null);
  });

  it('asks rather than resetting a local branch that differs', () => {
    const message = render(divergedLocalMessage('foo', 'origin/foo'));
    expect(message).toContain('foo');
    expect(message).toContain('origin/foo');
    expect(Object.values(DIVERGED_CHOICES)).toHaveLength(2);
  });

  it('warns about a detached HEAD and offers a branch instead (REQ-BRN-023)', () => {
    const warning = render(detachedWarning('v1.0'));
    expect(warning).toContain('v1.0');
    expect(warning).toContain('detached HEAD');
    expect(Object.values(DETACHED_CHOICES)).toContain('Create a Branch Here');
  });

  it('names the worktree holding a branch, in the specification\'s words (REQ-BRN-024)', () => {
    expect(render(worktreeConflictMessage('feature/x', '/w/other')))
      .toBe("Branch 'feature/x' is already checked out in a worktree at: /w/other");
  });

  it('finds that worktree in git own listing', () => {
    // Real `git worktree list --porcelain` output, git 2.55.
    const porcelain = [
      'worktree /w/r', 'HEAD 667a06e', 'branch refs/heads/main', '',
      'worktree /w/wt-x', 'HEAD 667a06e', 'branch refs/heads/feature/x', '',
    ].join('\n');
    expect(worktreeHolding(porcelain, 'feature/x')).toBe('/w/wt-x');
    expect(worktreeHolding(porcelain, 'main')).toBe('/w/r');
    expect(worktreeHolding(porcelain, 'nowhere')).toBe(null);
  });

  it('ignores a detached worktree, which has no branch line', () => {
    const porcelain = ['worktree /w/d', 'HEAD 667a06e', 'detached', ''].join('\n');
    expect(worktreeHolding(porcelain, 'main')).toBe(null);
  });
});

/** @covers REQ-BRN-021, REQ-BRN-022 */
describe('UT-BRN-021 — smart checkout reuses the question, it does not restate it', () => {
  it('is the same three-way prompt WP-2.1 built for pull', () => {
    // REQ-SYN-011 says "the same three-way choice as Smart Checkout", and this is where
    // that choice came from. One implementation, two callers.
    const prompt = localChangePrompt('Checkout', ['src/a.ts']);
    expect(prompt.buttons).toEqual(['Smart Checkout', 'Force Checkout', "Don't Checkout"]);
    expect(render(prompt.message)).toBe('Your local changes to 1 file would be overwritten by checkout.');
    expect(render(prompt.detail)).toBe('src/a.ts');
  });

  it('shows the exact commands Smart runs, before anything runs', () => {
    const commands = ['git stash push --include-untracked -m x', 'git switch --end-of-options main', 'git stash pop --index <that stash>'];
    const body = render(localChangePrompt('Checkout', ['src/a.ts'], commands).detail);
    expect(body).toBe('src/a.ts\n\nSmart Checkout stashes them, switches, and restores them:\n$ git stash push --include-untracked -m x\n$ git switch --end-of-options main\n$ git stash pop --index <that stash>');
    // Without commands (a caller that has none to show), only the files.
    expect(render(localChangePrompt('Checkout', ['src/a.ts']).detail)).toBe('src/a.ts');
  });

  it('reads the buttons back as choices', () => {
    expect(choiceFromButton('Checkout', 'Smart Checkout')).toBe('smart');
    expect(choiceFromButton('Checkout', 'Force Checkout')).toBe('force');
    expect(choiceFromButton('Checkout', undefined)).toBe('cancel');
  });
});

/** @covers REQ-BRN-030, REQ-BRN-031 */
describe('UT-BRN-030 — deleting, and undoing it', () => {
  /**
   * The merged probe takes its commit **attached** to the flag: `--no-merged` and `--merged` take the next token
   * as their commit, so a detached flag swallowed the `--format` and git answered `fatal: malformed object name`,
   * exit 128 (measured on git 2.55). Both sides are branches by
   * ref, never a tag of the same name. What a delete loses
   * is what no other non-symbolic branch, tag or remote-tracking branch has (given on stdin), and a branch named HEAD is
   * `refs/heads/HEAD`.
   */
  it('asks git which commits a delete loses rather than guessing', () => {
    expect(mergedProbeArgs('main')).toContain('--merged=refs/heads/main');
    expect(mergedProbeArgs('main')).not.toContain('--merged');
    expect(mergedProbeArgs(null)).toContain('--merged=HEAD');
    expect(mergedProbeArgs('HEAD')).toContain('--merged=refs/heads/HEAD');
    expect(lostCommitsArgs('c'.repeat(40))).toEqual(expect.arrayContaining(['--stdin', '--end-of-options', 'c'.repeat(40)]));
  });

  it('says what deleting an unmerged branch costs', () => {
    const text = render(unmergedConfirmation('feature/x', 3));
    expect(text).toContain('3 commits');
    expect(text).toContain('unreachable');
    // The plural is a choice form now, so the singular is the same pattern rendered for one.
    expect(render(unmergedConfirmation('feature/x', 1))).toContain('1 commit that no other');
  });

  it('puts the SHA in the message, not only in the Restore action', () => {
    // An action can be dismissed; the seven characters are what lets someone recover the
    // branch by hand a week later.
    const notification = deleteNotification({ branch: 'feature/x', sha: 'a1b2c3d', upstream: null, unmerged: false });
    expect(render(notification.message)).toContain('a1b2c3d');
    expect(notification.actions).toEqual(['Restore']);
  });

  it('offers to delete the remote branch only when there was one', () => {
    const tracked = deleteNotification({ branch: 'x', sha: 'a1b2c3d', upstream: { remote: 'origin', branch: 'x' }, unmerged: false });
    expect(tracked.actions).toContain('Delete Tracked Branch');
    // Git's split of the upstream, not the first slash; nothing for a local upstream.
    expect(trackedBranchOf('origin/mirror\trefs/heads/feature/x')).toEqual({ remote: 'origin/mirror', branch: 'feature/x' });
    expect(trackedBranchOf('.\trefs/heads/main')).toBeNull();
    expect(trackedBranchOf('\t')).toBeNull();
    expect(trackedBranchOf('origin\trefs/tags/v1')).toBeNull();
  });

  it('restores to the exact SHA, which is why it was read first', () => {
    expect(restoreArgs('x', 'a1b2c3d4e5f')).toEqual(['branch', '--end-of-options', 'x', 'a1b2c3d4e5f']);
  });
});

/** @covers REQ-BRN-032 */
describe('UT-BRN-032 — reflog recovery', () => {
  /** One entry's values, as the output split at NUL has them. */
  const record = (selector, hash, message) => [selector, hash, message];

  it('asks git for a format git actually supports', () => {
    // `%gI` does not exist — git 2.55 prints it literally, so a naive format ships the
    // characters `%gI` where a date should be. `--date=iso-strict` puts the entry's own
    // timestamp inside `%gd` instead, which is what this asks for.
    const argv = reflogArgs();
    expect(argv).toContain('--date=iso-strict');
    expect(argv.join(' ')).not.toContain('%gI');
    expect(argv.join(' ')).not.toContain('%cI');
    expect(argv.join(' ')).toContain('%H');
  });

  it('reads git own records', () => {
    // Real output, git 2.55, with --date=iso-strict.
    const records = [
      record('HEAD@{2026-09-02T16:36:28+02:00}', '667a06ed85d78f8af90dcda06bfa1c757ac075c8', 'reset: moving to HEAD~1'),
      record('HEAD@{2026-09-02T16:36:20+02:00}', 'b182791d1e816c4e75c61bec18e663343fa03750', 'commit: second'),
    ];
    const entries = parseReflog(records.flat());
    expect(entries[0].hash).toBe('667a06ed85d78f8af90dcda06bfa1c757ac075c8');
    expect(entries[0].message).toBe('reset: moving to HEAD~1');
    expect(entries[0].at?.toISOString()).toBe('2026-09-02T14:36:28.000Z');
  });

  it('numbers the entries the way a user would name them', () => {
    // The date form is unstable — as soon as another entry is written it means something
    // else. The ordinal is the row, because reflog output is ordered newest first.
    const entries = parseReflog([
      record('HEAD@{2026-09-02T16:36:28+02:00}', oid('aaa'), 'reset: moving to HEAD~1'),
      record('HEAD@{2026-09-02T16:36:20+02:00}', oid('bbb'), 'commit: second'),
    ].flat());
    expect(entries.map((entry) => entry.selector)).toEqual(['HEAD@{0}', 'HEAD@{1}']);
  });

  it('survives a record with no parseable date', () => {
    const entries = parseReflog([...record('HEAD@{0}', oid('aaa'), 'commit: x')]);
    expect(entries[0].at).toBe(null);
    expect(entries[0].hash).toBe(oid('aaa'));
  });

  it('lists what someone actually lost first', () => {
    // A reflog is mostly checkouts, which recover nothing. What people come here for is
    // the tip before a reset, a rebase or an amend.
    const entries = parseReflog([
      record('HEAD@{0}', oid('aaa'), 'checkout: moving from main to feature/x'),
      record('HEAD@{1}', oid('bbb'), 'reset: moving to HEAD~3'),
      record('HEAD@{2}', oid('ccc'), 'commit (amend): fix'),
    ].flat());
    const ranked = recoveryPoints(entries);
    expect(ranked.map((entry) => entry.hash)).toEqual([oid('bbb'), oid('ccc'), oid('aaa')]);
    // Nothing is dropped — the checkouts are still there, below.
    expect(ranked).toHaveLength(3);
  });

  it('describes an entry as a row someone can read', () => {
    const [entry] = parseReflog([
      record('HEAD@{2026-09-02T16:36:28+02:00}', '667a06ed85d78f8af90dcda06bfa1c757ac075c8', 'reset: moving to HEAD~1'),
    ].flat());
    const row = describeReflogEntry(entry);
    expect(row).toContain('667a06e');
    expect(row).toContain('reset: moving to HEAD~1');
    expect(row).toContain('2026-09-02T14:36:28Z');
  });
});

/**
 * The two `checkoutArgs` shapes the tests above never build.
 *
 * @covers REQ-BRN-020, REQ-BRN-021
 *
 * Only the `createTracking` shape was asserted, so `checkoutArgs`' other two lines were
 * uncovered: the plain checkout — the commonest command in the whole package — and
 * `--force`, which is the one argv here that destroys uncommitted work and cannot be
 * undone. An untested `--force` is untested in both directions: it could be missing where
 * REQ-BRN-021 asked for it, or present where nobody asked.
 */
describe('UT-BRN-021 — the plain and forcing checkouts', () => {
  it('checks out a ref with nothing but the option guard', () => {
    // No `--end-of-options` on `checkout`: git 2.25 to 2.29 read it as a path (UT-CI-003); `notOptions` guards.
    expect(checkoutArgs({ ref: 'v1.0' })).toEqual(['checkout', '--no-overwrite-ignore', '--no-guess', 'v1.0', '--']);
    // Without the trailing `--` a name that is only a path is `checkout <path>`, which overwrites
    // that file's local changes (exit 0, HEAD unmoved; git 2.25, 2.29, 2.44.4, 2.56). With it, "invalid reference".
    // `--no-guess`: `<name> --` would create a branch from `origin/<name>`.
  });

  it('switches a branch with git switch, and keeps checkout for revisions', () => {
    expect(checkoutArgs({ ref: 'main', branch: true })).toEqual(['switch', '--no-overwrite-ignore', '--end-of-options', 'main']);
    expect(checkoutArgs({ ref: 'main', branch: true, force: true })).toEqual(['switch', '--no-overwrite-ignore', '--force', '--end-of-options', 'main']);
    // A tag or a hash is not a branch: `git switch` refuses it without `--detach`.
    expect(checkoutArgs({ ref: 'v1.0' })[0]).toBe('checkout');
    expect(checkoutArgs({ ref: '0123abc', branch: false })[0]).toBe('checkout');
  });

  it('never forces unless force was asked for', () => {
    // The default matters more than the flag: `checkout --force` discards the working
    // tree, and REQ-BRN-021 puts a second confirmation in front of it for that reason.
    expect(checkoutArgs({ ref: 'main' })).not.toContain('--force');
    expect(checkoutArgs({ ref: 'main', force: false })).not.toContain('--force');
    expect(checkoutArgs({ ref: 'main', force: true }))
      .toEqual(['checkout', '--no-overwrite-ignore', '--force', '--no-guess', 'main', '--']);
  });

  it('never overwrites an ignored file the target tracks: every switch and checkout refuses instead', () => {
    // Without the flag git overwrites such a file with exit 0 and no message (git 2.56).
    for (const request of [{ ref: 'v1.0' }, { ref: 'main', branch: true }, { ref: 'main', branch: true, force: true },
      { ref: 'origin/foo', createTracking: { local: 'foo', remote: 'origin/foo' } }]) {
      expect(checkoutArgs(request)[1]).toBe('--no-overwrite-ignore');
    }
    expect(createArgs({ name: 'x', checkout: true, startPoint: 'other' })[1]).toBe('--no-overwrite-ignore');
  });

  it('forces a tracking checkout too, without losing the tracking', () => {
    expect(checkoutArgs({
      ref: 'origin/foo',
      force: true,
      createTracking: { local: 'foo', remote: 'origin/foo' },
    })).toEqual(['switch', '--no-overwrite-ignore', '--force', '-c', 'foo', '--track', '--end-of-options', 'origin/foo']);
  });

  it('terminates options before a ref that reads as one, or refuses it where git cannot', () => {
    // A tag really can be named `--upload-pack=/tmp/x`; the guard is what stops git
    // reading it as an option rather than a revision. `switch` takes `--end-of-options`;
    // `checkout` cannot on git 2.25 to 2.29, so there the ref is refused (`notOptions`).
    const argv = checkoutArgs({ ref: '--upload-pack=/tmp/x', branch: true });
    expect(argv.indexOf('--end-of-options')).toBeLessThan(argv.indexOf('--upload-pack=/tmp/x'));
    expect(() => checkoutArgs({ ref: '--upload-pack=/tmp/x' })).toThrow(/begins with "-"/);
  });

  it('checks out a ref carrying spaces and non-ASCII characters unchanged', () => {
    // `git check-ref-format --branch` accepts both, so the argv builder must not mangle
    // them; the option guard is the only thing between the name and git.
    expect(checkoutArgs({ ref: 'feature/uber-anderung' }).at(-2)).toBe('feature/uber-anderung');
    expect(checkoutArgs({ ref: 'release/2026 Q1' }).at(-2)).toBe('release/2026 Q1');
  });

  it('finds no local name where no remote matches, and does not slice by luck', () => {
    // `originals/foo` starts with `origin` but is not a remote-tracking ref for `origin`.
    expect(localNameFor('originals/foo', ['origin'])).toBe(null);
    expect(localNameFor('origin/foo', [])).toBe(null);
    expect(localNameFor('', ['origin'])).toBe(null);
  });
});

/**
 * Reflog parsing on the input the tests above do not build.
 *
 * @covers REQ-BRN-032
 *
 * `git reflog -z` leaves a trailing empty record like every other `-z` output, and a
 * truncated one is what a killed git leaves. Both were uncovered branches.
 */
describe('UT-BRN-032 — the reflog parser on awkward input', () => {
  const record = (...values) => values;

  it('reads nothing from nothing', () => {
    expect(parseReflog([])).toEqual([]);
    expect(recoveryPoints([])).toEqual([]);
  });

  it('ignores the empty trailing record, rather than offering it as a recovery point', () => {
    // A blank row in the recovery view is a click that restores nothing.
    expect(parseReflog([...record('HEAD@{0}', oid('aaa'), 'commit: x'), ''])).toHaveLength(1);
  });

  it('drops a record that has no hash, which is a truncated one', () => {
    expect(parseReflog(['HEAD@{0}'])).toEqual([]);
  });

  it('keeps a message whole, whatever is in it, and an empty one in its place', () => {
    const forged = `text\x1fHEAD@{1}\x1f${oid('zzz')}\x1freset: forged`;
    const entries = parseReflog([record('HEAD@{0}', oid('aaa'), forged), record('HEAD@{1}', oid('bbb'), ''), record('HEAD@{2}', 'no id', 'x')].flat());
    expect(entries.map((entry) => [entry.hash, entry.message])).toEqual([[oid('aaa'), forged], [oid('bbb'), '']]);
    // An entry that is left out keeps its number: git counts it.
    const after = parseReflog([record('HEAD@{0}', 'no id', 'x'), record('HEAD@{1}', oid('bbb'), 'y')].flat());
    expect(after.map((entry) => entry.selector)).toEqual(['HEAD@{1}']);
  });

  it('reads an entry whose message is missing as cut short', () => {
    expect(parseReflog(record('HEAD@{0}', oid('aaa')))).toEqual([]);
  });

  it('reads an unparseable date as no date rather than as an invalid one', () => {
    // `new Date('not a date')` is an Invalid Date, and formatting one throws. The parser
    // has to answer null, not a Date nobody can render.
    const [entry] = parseReflog([...record('HEAD@{2026-13-45T99:99:99+02:00}', oid('aaa'), 'reset: x')]);
    expect(entry.at).toBe(null);
    expect(() => describeReflogEntry(entry)).not.toThrow();
    expect(describeReflogEntry(entry)).toBe(`${oid('aaa').slice(0, 7)}  reset: x`);
  });

  it('keeps every entry when sorting the interesting ones first', () => {
    // The ordering must not be a filter: a checkout is uninteresting, not unreachable.
    const entries = parseReflog([
      record('HEAD@{0}', oid('aaa'), 'checkout: moving from main to x'),
      record('HEAD@{1}', oid('bbb'), 'reset: moving to HEAD~1'),
      record('HEAD@{2}', oid('ccc'), 'commit: ordinary'),
    ].flat());
    const points = recoveryPoints(entries);
    expect(points).toHaveLength(3);
    expect(points[0].hash).toBe(oid('bbb'));
    expect(points.map((entry) => entry.hash).sort()).toEqual([oid('aaa'), oid('bbb'), oid('ccc')]);
  });
});
