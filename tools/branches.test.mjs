/**
 * The branches popup, the pure half — UT-BRN-004, UT-BRN-007.
 *
 * @covers REQ-BRN-001, REQ-BRN-002, REQ-BRN-003, REQ-BRN-004, REQ-BRN-005, REQ-BRN-006, REQ-BRN-007
 *
 * IT-BRN-001…007 and E2E-BRN-001/005 drive a real picker and belong to tiers 2 and 3.
 */

import { describe, it, expect } from 'vitest';
import {
  BRANCH_SECTIONS, SECTION_LABELS, sectionOf, sectionsFor,
  branchListArgs, parseBranchRefs, FIELD,
  rowDescription, groupByPrefix,
  BRANCH_ACTIONS, actionLabel, enablementOf, pullIntoArgs, pullIntoOptionLike, pullSource, updateArgs,
  parseTrack, describeTracking, lastFetchLabel,
  createOffer,
  switchableRefs,
} from '../src/core/branches/popup.ts';
import { render } from './render.mjs';

const head = (name, over = {}) => ({
  name, ref: `refs/heads/${name}`, upstream: null, hash: 'abc1234', current: false, track: '', ...over,
});
const remote = (name) => ({
  name, ref: `refs/remotes/${name}`, upstream: null, hash: 'abc1234', current: false, track: '',
});
const tag = (name) => ({
  name, ref: `refs/tags/${name}`, upstream: null, hash: 'abc1234', current: false, track: '',
});

/** @covers REQ-BRN-001 */
describe('UT-BRN-001 — the sections, in the order the requirement fixes', () => {
  it('names them in that order', () => {
    expect([...BRANCH_SECTIONS]).toEqual([
      'current', 'recent', 'favourites', 'local', 'remote', 'tags',
    ]);
    for (const section of BRANCH_SECTIONS) expect(SECTION_LABELS[section]).toBeTruthy();
  });

  it('omits a section with nothing in it', () => {
    const groups = sectionsFor({
      refs: [head('main', { current: true })],
      favourites: [],
      recent: [],
    });
    expect(groups.map((group) => group.section)).toEqual(['current']);
  });

  it('puts each branch in exactly one section', () => {
    // Favourites and Recent promote *out of* Local rather than copying it. A list showing
    // `main` three times is a list nobody can count.
    const refs = [head('main', { current: true }), head('feature/a'), head('old')];
    const groups = sectionsFor({ refs, favourites: ['feature/a'], recent: ['old'] });
    const names = groups.flatMap((group) => group.refs.map((ref) => ref.name));
    expect(names).toEqual([...new Set(names)]);
    expect(groups.map((group) => group.section)).toEqual(['current', 'recent', 'favourites']);
  });

  it('keeps the order even when the middle sections are empty', () => {
    const refs = [head('main', { current: true }), head('x'), remote('origin/main'), tag('v1')];
    const groups = sectionsFor({ refs, favourites: [], recent: [] });
    expect(groups.map((group) => group.section)).toEqual(['current', 'local', 'remote', 'tags']);
  });

  it('sorts a ref into its section by the full ref, not by its name', () => {
    // `origin/main` is a remote because of `refs/remotes/`, not because of the slash.
    expect(sectionOf(remote('origin/main'))).toBe('remote');
    expect(sectionOf(head('feature/origin/main'))).toBe('local');
    expect(sectionOf(tag('v1.0'))).toBe('tags');
    expect(sectionOf(head('main', { current: true }))).toBe('current');
  });

  it('can hide Recent and Tags independently (REQ-BRN-004)', () => {
    const refs = [head('main', { current: true }), head('old'), tag('v1')];
    const shown = sectionsFor({ refs, favourites: [], recent: ['old'] });
    expect(shown.map((group) => group.section)).toContain('recent');
    expect(shown.map((group) => group.section)).toContain('tags');

    const hidden = sectionsFor({
      refs, favourites: [], recent: ['old'], showRecent: false, showTags: false,
    });
    expect(hidden.map((group) => group.section)).not.toContain('recent');
    expect(hidden.map((group) => group.section)).not.toContain('tags');
    expect(hidden.map((group) => group.section)).toContain('local');
  });
});

/** @covers REQ-BRN-001 */
describe('UT-BRN-001 — reading the refs', () => {
  /**
   * DEFECT, pinned rather than fixed — `src/core/branches/popup.ts:47`. See
   * `IT-BRN-030` in `tests/integration/default/branches.test.ts`, which runs this argv.
   *
   * **`git for-each-ref` has no `-z`.** Measured on git 2.55:
   *
   *     $ git for-each-ref --format='%(refname)' -z refs/heads
   *     error: unknown switch `z'                                  exit 129
   *
   * It is not in `git for-each-ref -h` at all. `git log`, `git status`, `git diff` and
   * `git ls-files` take it; this one does not.
   *
   * `src/branches/popup.ts:67` hands the result to `GitExecutor.records`, which does not
   * throw on a non-zero exit, and the call site never reads `exitCode` — so the failure is
   * silent and `parseBranchRefs([])` returns nothing. **The branches popup lists no
   * branches at all**, and so does the create-branch picker's existing-name list
   * (`src/branches/create.ts:22`), which is what REQ-BRN-011's duplicate-name check reads.
   *
   * The assertion that stood here was `expect(argv).toContain('-z')` — pinning the defect
   * in place. The tier-2 test that was supposed to catch it
   * (`tests/integration/default/branches.test.ts:38`) runs its *own* `for-each-ref`
   * without the flag and asserts git's output, so it would pass
   * without the extension.
   */
  it('asks git for every ref the popup lists, in one invocation', () => {
    const argv = branchListArgs();
    expect(argv[0]).toBe('for-each-ref');
    expect(argv).toContain('refs/heads');
    expect(argv).toContain('refs/remotes');
    expect(argv).toContain('refs/tags');
    // Every field the popup needs is asked for, in one invocation rather than three.
    const format = argv.find((arg) => arg.startsWith('--format='));
    for (const field of ['%(refname:short)', '%(refname)', '%(upstream:short)',
      '%(objectname:short)', '%(HEAD)', '%(upstream:track)']) {
      expect(format).toContain(field);
    }
    // Deliberately *not* asserted here: whether `-z` is present. Whether git accepts the
    // list is tier 2's question, and tier 2 now asks it.
  });

  it('reads git own records', () => {
    // Real `for-each-ref` output, git 2.55, with the unit separator between fields:
    //   main|refs/heads/main|origin/main|79f65d8|*|[ahead 1]
    const records = [
      ['main', 'refs/heads/main', 'origin/main', '79f65d8', '*', '[ahead 1]'].join(FIELD),
      ['feature/b', 'refs/heads/feature/b', '', 'b080905', ' ', ''].join(FIELD),
    ];
    expect(parseBranchRefs(records)).toEqual([
      { name: 'main', ref: 'refs/heads/main', upstream: 'origin/main', hash: '79f65d8', current: true, track: '[ahead 1]' },
      { name: 'feature/b', ref: 'refs/heads/feature/b', upstream: null, hash: 'b080905', current: false, track: '' },
    ]);
  });

  it('reads the records as git delimits them, newline and all', () => {
    // `for-each-ref --format=…%00` prints `…%00\n` per ref, so split on NUL every record after
    // the first starts with the newline (measured, git 2.56). Names came out as `\nfeature/b`.
    const output = [['main', 'refs/heads/main', '', 'a', '*', ''], ['feature/b', 'refs/heads/feature/b', '', 'b', ' ', '']]
      .map((fields) => `${fields.join(FIELD)}\0\n`).join('');
    expect(parseBranchRefs(output.split('\0')).map((ref) => ref.name)).toEqual(['main', 'feature/b']);
  });

  it('ignores the empty trailing record -z always leaves', () => {
    expect(parseBranchRefs([['x', 'refs/heads/x', '', 'a', ' ', ''].join(FIELD), ''])).toHaveLength(1);
  });
});

/** @covers REQ-BRN-002 */
describe('UT-BRN-002 — search', () => {
  // The picker searches label and description (`matchOnDescription`); what a row can be
  // found by is what it says.
  it('puts the tracked upstream in the searched text', () => {
    // "origin/main" is what people type when they mean the branch that tracks it.
    const ref = head('main', { upstream: 'origin/main', hash: 'a1b2c3d' });
    expect(rowDescription(ref, '2 incoming')).toBe('a1b2c3d  → origin/main  2 incoming');
  });

  it('says nothing of an upstream a branch does not have', () => {
    expect(rowDescription(head('local-only', { hash: 'a1b2c3d' }), '')).toBe('a1b2c3d');
  });
});

/** @covers REQ-BRN-003 */
describe('UT-BRN-003 — favourites', () => {
  it('lifts a favourite above the rest', () => {
    const refs = [head('main', { current: true }), head('feature/a'), head('other')];
    const groups = sectionsFor({ refs, favourites: ['feature/a'], recent: [] });
    const sections = groups.map((group) => group.section);
    expect(sections.indexOf('favourites')).toBeLessThan(sections.indexOf('local'));
    expect(groups.find((group) => group.section === 'favourites').refs.map((ref) => ref.name))
      .toEqual(['feature/a']);
  });

  it('restricts the list to favourites when asked', () => {
    const refs = [head('main', { current: true }), head('feature/a'), head('other'), tag('v1')];
    const groups = sectionsFor({ refs, favourites: ['feature/a'], recent: [], favouritesOnly: true });
    expect(groups.map((group) => group.section)).toEqual(['current', 'favourites']);
  });

  it('never makes a remote branch or a tag a favourite', () => {
    // Favourites are branches you work on; a tag is not one.
    const refs = [head('main', { current: true }), remote('origin/x'), tag('v1')];
    const groups = sectionsFor({ refs, favourites: ['origin/x', 'v1'], recent: [] });
    expect(groups.map((group) => group.section)).not.toContain('favourites');
  });
});

/** @covers REQ-BRN-004 */
describe('UT-BRN-004 — grouping by prefix', () => {
  it('collapses two branches sharing a prefix, as the acceptance says', () => {
    const tree = groupByPrefix([head('feature/a'), head('feature/b'), head('main')]);
    expect(tree.children.map((node) => node.prefix)).toEqual(['feature']);
    expect(tree.children[0].refs.map((ref) => ref.name)).toEqual(['a', 'b']);
    expect(tree.refs.map((ref) => ref.name)).toEqual(['main']);
  });

  it('does not collapse a prefix carrying one branch', () => {
    // A node you must expand to find one thing is a click for nothing.
    const tree = groupByPrefix([head('feature/only'), head('main')]);
    expect(tree.children).toEqual([]);
    expect(tree.refs.map((ref) => ref.name)).toEqual(['feature/only', 'main']);
  });

  it('nests deeper prefixes', () => {
    const tree = groupByPrefix([
      head('feature/ui/a'), head('feature/ui/b'), head('feature/api/c'), head('feature/api/d'),
    ]);
    expect(tree.children.map((node) => node.prefix)).toEqual(['feature']);
    expect(tree.children[0].children.map((node) => node.prefix).sort()).toEqual(['api', 'ui']);
  });

  it('leaves a flat list flat', () => {
    const tree = groupByPrefix([head('main'), head('develop')]);
    expect(tree.children).toEqual([]);
    expect(tree.refs).toHaveLength(2);
  });
});

/** @covers REQ-BRN-005 */
describe('UT-BRN-005 — Pull into the current branch, and Update without a checkout', () => {
  // A bare `git pull` integrates the *current* branch's own upstream whatever row was picked,
  // and leaves the picked branch where it was; both must name the picked branch.
  const local = { name: 'feature', ref: 'refs/heads/feature', upstream: 'origin/feature', current: false };
  const remote = { name: 'origin/feature', ref: 'refs/remotes/origin/feature', upstream: null, current: false };
  const remotes = ['origin'];
  const pull = BRANCH_ACTIONS.find((action) => action.id === 'pullUsingMerge');

  it('names the branch the pull lands on, not the one it pulls from', () => {
    expect(actionLabel(pull, 'feature', 'main')).toBe('Pull into main Using Merge');
  });

  it('pulls the picked branch\'s remote counterpart into the current branch', () => {
    expect(pullSource(local)).toBe('origin/feature');
    expect(pullSource(remote)).toBe('origin/feature');
    expect(pullIntoArgs(local, false, remotes)).toEqual(['pull', '--no-rebase', '--end-of-options', 'origin', 'refs/heads/feature']);
    expect(pullIntoArgs(remote, true, remotes)).toEqual(['pull', '--rebase', '--end-of-options', 'origin', 'refs/heads/feature']);
    expect(pullIntoArgs({ ...local, upstream: null }, false, remotes)).toBeNull();
    // A remote branch advertised as `--upload-pack=<path>` is refused, not pulled.
    const hostile = { ...local, upstream: 'origin/--upload-pack=/tmp/x' };
    // The branch is qualified, so a hostile branch name is harmless and pulled as a ref;
    // a hostile *remote* name is what is still refused.
    expect(pullIntoArgs(hostile, false, remotes)?.at(-1)).toBe('refs/heads/--upload-pack=/tmp/x');
    expect(pullIntoArgs({ ...local, upstream: 'origin/+main' }, false, remotes)?.at(-1)).toBe('refs/heads/+main');
    const hostileRemote = { ...local, upstream: '--upload-pack=/tmp/x/main' };
    expect(pullIntoArgs(hostileRemote, false, ['--upload-pack=/tmp/x'])).toBeNull();
    expect(pullIntoOptionLike(hostileRemote, ['--upload-pack=/tmp/x'])).toBe('--upload-pack=/tmp/x');
    expect(pullIntoOptionLike(local, remotes)).toBeNull();
  });

  it('offers Pull into on a remote branch, which has no upstream of its own', () => {
    const remoteContext = { branch: 'origin/feature', section: 'remote', currentBranch: 'main', upstream: null };
    expect(enablementOf(pull, remoteContext).enabled).toBe(true);
    expect(enablementOf(pull, { ...remoteContext, currentBranch: null }).enabled).toBe(false);
  });

  it('updates another branch by fetching into it, which only ever fast-forwards', () => {
    // The remote and its ref come by `%(upstream:remotename)\t%(upstream:remoteref)`, git's own split of the upstream.
    expect(updateArgs(local, 'origin\trefs/heads/feature')).toEqual(['fetch', '--end-of-options', 'origin', 'refs/heads/feature:refs/heads/feature']);
    expect(updateArgs({ ...local, current: true }, 'origin\trefs/heads/feature')).toEqual(['pull', '--ff-only']);
    expect(updateArgs(local, '')).toBeNull();
    // Under +refs/heads/*:refs/remotes/origin/team/*, origin/team/foo is the remote's foo.
    expect(updateArgs(local, 'origin\trefs/heads/foo')).toEqual(['fetch', '--end-of-options', 'origin', 'refs/heads/foo:refs/heads/feature']);
    // A local upstream: named, not run.
    expect(updateArgs(local, '.\trefs/heads/main')).toEqual({ local: 'main' });
  });

  it('splits a remote ref by the known remotes, so a remote named team/a is one remote', () => {
    // It split at the first `/`: `team/a/main` became remote `team`, branch `a/main`.
    const nested = ['origin', 'team', 'team/a'];
    const row = { name: 'team/a/main', ref: 'refs/remotes/team/a/main', upstream: null, current: false };
    expect(pullIntoArgs(row, false, nested)).toEqual(['pull', '--no-rebase', '--end-of-options', 'team/a', 'refs/heads/main']);
    expect(updateArgs(local, 'team/a\trefs/heads/main')).toEqual(['fetch', '--end-of-options', 'team/a', 'refs/heads/main:refs/heads/feature']);
    // The control: `team/x` is not a known remote, so it is remote `team`, branch `x`.
    expect(pullIntoArgs({ ...row, name: 'team/x', ref: 'refs/remotes/team/x' }, false, nested)).toEqual(['pull', '--no-rebase', '--end-of-options', 'team', 'refs/heads/x']);
    // A name under no known remote gives nothing to run.
    expect(pullIntoArgs({ ...row, name: 'gone/main', ref: 'refs/remotes/gone/main' }, false, nested)).toBeNull();
  });

  it('offers Push… on local sections only, never on a remote branch', () => {
    const push = BRANCH_ACTIONS.find((action) => action.id === 'push');
    expect(actionLabel(push, 'feat')).toBe('Push…');
    for (const section of ['local', 'current', 'favourites', 'recent']) {
      expect(enablementOf(push, { branch: 'feat', section, currentBranch: 'main', upstream: null }).enabled).toBe(true);
    }
    // It pushed the checked-out branch from an origin row.
    expect(enablementOf(push, { branch: 'origin/feat', section: 'remote', currentBranch: 'main', upstream: null }).enabled).toBe(false);
  });

  it('keeps Update to local branches', () => {
    const update = BRANCH_ACTIONS.find((action) => action.id === 'update');
    expect(enablementOf(update, { branch: 'origin/feature', section: 'remote', currentBranch: 'main', upstream: 'x' }).enabled)
      .toBe(false);
  });
});

describe('UT-BRN-005 — the action set', () => {
  it('implements every row of the requirement table', () => {
    expect(BRANCH_ACTIONS.map((action) => action.id)).toEqual([
      'checkout', 'newBranch', 'checkoutAndRebase', 'compareWithCurrent', 'diffWithWorkingTree',
      'rebaseCurrentOnto', 'mergeIntoCurrent', 'pullUsingMerge', 'pullUsingRebase', 'rename',
      'update', 'delete', 'push', 'showInLog', 'newWorktree',
    ]);
  });

  it('interpolates the branch name, never a bare "Selected"', () => {
    // The acceptance: with `feature/x` highlighted, the menu reads
    // "New Branch from 'feature/x'…" — the name, not a pronoun.
    const newBranch = BRANCH_ACTIONS.find((action) => action.id === 'newBranch');
    expect(actionLabel(newBranch, 'feature/x')).toBe('New Branch from feature/x…');
    const checkout = BRANCH_ACTIONS.find((action) => action.id === 'checkout');
    expect(actionLabel(checkout, 'feature/x')).toBe('Checkout feature/x');
  });

  it('keeps the specification\'s wording where the label carries no name', () => {
    const labels = new Map(BRANCH_ACTIONS.map((action) => [action.id, action.label]));
    expect(labels.get('checkoutAndRebase')).toBe('Checkout and Rebase onto Current');
    expect(labels.get('rebaseCurrentOnto')).toBe('Rebase Current onto Selected');
    expect(labels.get('mergeIntoCurrent')).toBe('Merge into Current');
    expect(labels.get('diffWithWorkingTree')).toBe('Show Diff with Working Tree');
  });

  it('leaves a label without a placeholder alone', () => {
    const update = BRANCH_ACTIONS.find((action) => action.id === 'update');
    expect(actionLabel(update, 'feature/x')).toBe('Update');
  });
});

/** @covers REQ-BRN-006 */
describe('UT-BRN-006 — enablement reflects reality', () => {
  const context = (over = {}) => ({
    branch: 'feature/x', section: 'local', currentBranch: 'main', upstream: null, ...over,
  });
  const action = (id) => BRANCH_ACTIONS.find((candidate) => candidate.id === id);

  it('disables rebase in detached HEAD, and says why', () => {
    // The requirement's own acceptance, in the specification's own words.
    const result = enablementOf(action('rebaseCurrentOnto'), context({ currentBranch: null }));
    expect(result.enabled).toBe(false);
    expect(render(result.reason)).toBe('Rebase is not possible in the detached HEAD state');
  });

  it('disables update where no upstream is configured', () => {
    const result = enablementOf(action('update'), context({ upstream: null }));
    expect(result.enabled).toBe(false);
    expect(render(result.reason)).toBe('Tracked branch is not configured for feature/x');
  });

  it('enables update once there is one', () => {
    expect(enablementOf(action('update'), context({ upstream: 'origin/feature/x' })).enabled).toBe(true);
  });

  it('disables update for a branch checked out in another worktree', () => {
    const result = enablementOf(
      action('update'),
      context({ upstream: 'origin/feature/x', checkedOutInWorktree: '/w/other' }),
    );
    expect(result.enabled).toBe(false);
    expect(render(result.reason)).toBe('feature/x is checked out in another worktree (/w/other), so Update cannot move it here.');
  });

  it('refuses to delete the branch you are on, or a protected one', () => {
    expect(render(enablementOf(action('delete'), context({ branch: 'main' })).reason))
      .toBe('The branch you are on cannot be deleted');
    expect(enablementOf(action('delete'), context({ protectedBranch: true })).enabled).toBe(false);
  });

  it('refuses to merge or rebase a branch onto itself', () => {
    expect(enablementOf(action('mergeIntoCurrent'), context({ branch: 'main' })).enabled).toBe(false);
    expect(enablementOf(action('rebaseCurrentOnto'), context({ branch: 'main' })).enabled).toBe(false);
  });

  it('keeps a local-only action off a tag, with a reason rather than by hiding it', () => {
    const result = enablementOf(action('rename'), context({ section: 'tags', branch: 'v1.0' }));
    expect(result.enabled).toBe(false);
    expect(render(result.reason)).toContain('local branches only');
  });

  it('gives every refusal a reason', () => {
    // A disabled row with no tooltip teaches nothing, which is what REQ-BRN-006 is about.
    for (const candidate of BRANCH_ACTIONS) {
      for (const state of [context(), context({ currentBranch: null }), context({ section: 'tags' })]) {
        const result = enablementOf(candidate, state);
        if (!result.enabled) expect(result.reason, candidate.id).toBeTruthy();
      }
    }
  });
});

/** @covers REQ-BRN-007 */
describe('UT-BRN-007 — incoming and outgoing', () => {
  it('reads git own track field', () => {
    // Real `%(upstream:track)` output, git 2.55.
    expect(parseTrack('[ahead 1, behind 2]', 'origin/main')).toMatchObject({ ahead: 1, behind: 2 });
    expect(parseTrack('[ahead 1]', 'origin/main')).toMatchObject({ ahead: 1, behind: 0 });
    expect(parseTrack('[gone]', 'origin/x')).toMatchObject({ gone: true });
    expect(parseTrack('', 'origin/main')).toMatchObject({ ahead: 0, behind: 0, untracked: false });
  });

  it('tells no upstream from an upstream with nothing to report', () => {
    // Both give an empty track field; only `%(upstream:short)` separates them.
    expect(parseTrack('', null).untracked).toBe(true);
    expect(parseTrack('', 'origin/main').untracked).toBe(false);
  });

  it('shows both counts for a diverged branch', () => {
    const text = render(describeTracking(parseTrack('[ahead 2, behind 3]', 'origin/main'), true));
    expect(text).toContain('3 incoming');
    expect(text).toContain('2 outgoing');
  });

  it('says "unknown", not "0", for a branch never fetched', () => {
    // The requirement's acceptance, and the reason it exists: `%(upstream:track)` compares
    // against the remote-tracking ref, which is only as current as the last fetch. Zero
    // incoming and never-looked are the same number and different facts.
    const text = render(describeTracking(parseTrack('', 'origin/main'), false));
    expect(text).not.toContain('0');
    expect(text).toContain('never fetched');
  });

  it('qualifies counts it knows are stale', () => {
    const text = render(describeTracking(parseTrack('[behind 3]', 'origin/main'), false));
    expect(text).toContain('3 incoming');
    expect(text).toContain('not be fetched');
  });

  it('says up to date only when it has looked', () => {
    expect(render(describeTracking(parseTrack('', 'origin/main'), true))).toBe('up to date');
  });

  it('says nothing at all for an untracked branch', () => {
    // `null` now, not an empty sentence: nothing to say rather than something empty.
    expect(describeTracking(parseTrack('', null), true)).toBeNull();
  });

  it('names a gone upstream rather than reporting zero', () => {
    expect(render(describeTracking(parseTrack('[gone]', 'origin/x'), true))).toBe('upstream is gone');
  });

  it('reports the last fetch in the specification\'s own line', () => {
    expect(render(lastFetchLabel(null))).toBe('Last fetch: never');
    expect(render(lastFetchLabel(new Date('2026-09-02T08:30:00.000Z'))))
      .toBe('Last fetch: 2026-09-02T08:30:00Z');
  });
});

/**
 * UT-TW-017 — the branch control on a repository row.
 *
 * @covers REQ-TW-017
 *
 * The request was a dropdown *"where I can switch branches by selecting exiting branches or
 * by typing in an existing or a new branch"*. A `TreeItem` cannot host a combo box, so the
 * control is a quick pick — and the half worth testing is not the widget but the two
 * decisions behind it: which refs it offers, and when typing a name means "create this".
 */
describe('UT-TW-017 — what the branch switcher offers', () => {
  const ref = (name, overrides = {}) => ({
    name, ref: `refs/heads/${name}`, upstream: null, hash: 'a'.repeat(40),
    current: false, track: '', ...overrides,
  });
  const valid = (name) => !name.includes('..');

  it('offers to create a name that does not exist', () => {
    expect(createOffer('feature/new', ['main', 'develop'], valid)).toBe('feature/new');
  });

  it('offers nothing for a name that is already a branch', () => {
    // Two entries under one name, doing different things, is worse than one entry.
    expect(createOffer('main', ['main'], valid)).toBeNull();
  });

  it('offers nothing until something is typed', () => {
    expect(createOffer('', ['main'], valid)).toBeNull();
    expect(createOffer('   ', ['main'], valid)).toBeNull();
  });

  it('trims, so a trailing space does not create a different branch', () => {
    expect(createOffer('  feature/x  ', ['main'], valid)).toBe('feature/x');
  });

  it('offers nothing for a name git would refuse, so the failure comes before the click', () => {
    expect(createOffer('bad..name', ['main'], valid)).toBeNull();
  });

  it('offers local and remote branches, and never a tag', () => {
    // Checking out a tag detaches HEAD, which is not "switch branch" — REQ-BRN-022 owns
    // that flow, with the warning it needs.
    const refs = [
      ref('main', { current: true }),
      ref('origin/main', { ref: 'refs/remotes/origin/main' }),
      ref('v1.0', { ref: 'refs/tags/v1.0' }),
    ];
    expect(switchableRefs(refs).map((entry) => entry.name)).toEqual(['main', 'origin/main']);
  });
});
