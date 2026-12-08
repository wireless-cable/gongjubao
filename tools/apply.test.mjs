/**
 * Merge, rebase, cherry-pick and revert — UT-APL-001, UT-APL-010, UT-APL-020, UT-APL-021.
 *
 * Every one of REQ-APL-001…033 is claimed by a specific test below, not by a blanket
 * `@covers` here. A file-level list of sixteen ids satisfies the gate whether or not the
 * assertions underneath it exist — a false green. The per-test tags are the ones that have to stay honest.
 *
 * IT-APL-001…034 need a host and a repository with a conflict in it, and belong to tier 2.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
import {
  MERGE_OPTIONS, mergeArgs, conflictingMergeOptions, alreadyMergedProbeArgs, alreadyMergedMessage,
} from '../src/core/apply/merge.ts';
import {
  REBASE_OPTIONS, rebaseArgs, unavailableReason, editorCannotShowMerges, EDITOR_CANNOT_SHOW_MERGES,
  PUBLISHED_REBASE_WARNING, PUBLISHED_REBASE_CHOICES,
  abortRollbackQuestion, ABORT_ROLLBACK_CHOICES, remoteHeadArgs, rebaseDefault, optionRow, REBASE_PLACEHOLDER,
} from '../src/core/apply/rebase.ts';
import { describeOperation, operationArgs } from '../src/core/repository/operation.ts';
import {
  orderCommitsArgs, cherryPickArgs, cherryPickProgress, referenceByDefault, pushedToProtected, revertArgs, parentsArgs, parseParents, isMergeCommit, mainlineChoices,
} from '../src/core/apply/pick.ts';
import { render } from './render.mjs';
import { settingProperties } from './manifest.mjs';

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
import { cherryPickTrailer } from '../tests/integration/support/spec-tables.ts';

/** @covers REQ-APL-001 */
describe('UT-APL-001 — the merge options', () => {
  it('offers all seven the requirement names', () => {
    expect(MERGE_OPTIONS.map((option) => option.flag)).toEqual([
      '--no-ff', '--ff-only', '--squash', '-m', '--no-commit', '--no-verify',
      '--allow-unrelated-histories',
    ]);
  });

  it('labels each with the verified description, not with the flag', () => {
    const byId = new Map(MERGE_OPTIONS.map((option) => [option.id, option.description]));
    expect(byId.get('noFf')).toBe('Create a merge commit even if it can be fast-forwarded');
    expect(byId.get('ffOnly')).toBe('Merge only if it can be fast-forwarded');
    expect(byId.get('squash')).toBe('Create a single commit for all merged changes');
    expect(byId.get('allowUnrelated')).toBe('Allow merging histories that do not share a common ancestor.');
    for (const option of MERGE_OPTIONS) expect(option.description, option.id).not.toContain('--');
  });

  it('produces the corresponding flag, which is the acceptance', () => {
    expect(mergeArgs({ branch: 'x', options: ['noFf'] })).toEqual([
      'merge', '--no-ff', '--end-of-options', 'x',
    ]);
    expect(mergeArgs({ branch: 'x', options: ['squash', 'noVerify'] })).toEqual([
      'merge', '--squash', '--no-verify', '--end-of-options', 'x',
    ]);
  });

  it('emits -m with its value or not at all', () => {
    // A bare `-m` would consume the branch name as its message.
    expect(mergeArgs({ branch: 'x', options: ['message'] })).toEqual(['merge', '--end-of-options', 'x']);
    expect(mergeArgs({ branch: 'x', options: ['message'], message: 'why' })).toEqual([
      'merge', '-m', 'why', '--end-of-options', 'x',
    ]);
  });

  it('names the pairs that contradict each other', () => {
    expect(conflictingMergeOptions(['noFf', 'ffOnly'])).toEqual([['ffOnly', 'noFf']]);
    expect(conflictingMergeOptions(['squash', 'noCommit'])).toEqual([]);
  });

  it('terminates options before the branch', () => {
    const argv = mergeArgs({ branch: '--upload-pack=/tmp/x' });
    expect(argv.indexOf('--end-of-options')).toBeLessThan(argv.indexOf('--upload-pack=/tmp/x'));
  });
});

/** @covers REQ-APL-002, REQ-APL-003 */
describe('UT-APL-002 — a branch already merged', () => {
  it('asks git rather than creating an empty merge to find out', () => {
    // `merge-base --is-ancestor <branch> HEAD` exits 0 when HEAD already contains it.
    // Measured on git 2.55, both directions.
    expect(alreadyMergedProbeArgs('feature')).toEqual([
      'merge-base', '--is-ancestor', '--end-of-options', 'feature', 'HEAD',
    ]);
  });

  it('reports it in the specification\'s words', () => {
    expect(render(alreadyMergedMessage('feature'))).toBe("Branch 'feature' is already merged");
  });

});

/** @covers REQ-APL-010 */
describe('UT-APL-010 — the rebase options', () => {
  it('offers all eight, in the requirement order', () => {
    expect(REBASE_OPTIONS.map((option) => option.id)).toEqual([
      'onto', 'interactive', 'updateRefs', 'rebaseMerges', 'switchBranch',
      'keepEmpty', 'root', 'autosquash',
    ]);
  });

  it('calls --rebase-merges "Recreate commits topology", not "Preserve merges"', () => {
    // The requirement is emphatic about this one: "Preserve merges" is the *old* flag's
    // name, which git retired, and which everybody still writes.
    const option = REBASE_OPTIONS.find((candidate) => candidate.id === 'rebaseMerges');
    expect(option.description).toBe('Recreate commits topology');
    expect(REBASE_OPTIONS.map((candidate) => candidate.description).join(' ')).not.toContain('Preserve merges');
  });

  it('describes each in the specification\'s words', () => {
    const byId = new Map(REBASE_OPTIONS.map((option) => [option.id, option.description]));
    expect(byId.get('onto')).toBe('Specify a new base for the rebased commits');
    expect(byId.get('updateRefs')).toBe('Auto-update branches pointing to rebased commits');
    expect(byId.get('autosquash')).toBe('Auto-squash commits marked for fixup or squash');
  });

  it('turns the flag options into flags, and leaves the two that are not', () => {
    expect(rebaseArgs({ upstream: 'main', options: ['interactive', 'autosquash'] })).toEqual([
      'rebase', '--no-autostash', '--interactive', '--autosquash', '--end-of-options', 'main',
    ]);
    // `switchBranch` is a dialog control; `onto` carries a value and is emitted as a pair.
    expect(rebaseArgs({ upstream: 'main', options: ['switchBranch'] })).toEqual([
      'rebase', '--no-autostash', '--end-of-options', 'main',
    ]);
    expect(rebaseArgs({ upstream: 'main', onto: 'release' })).toEqual([
      'rebase', '--no-autostash', '--onto', 'release', '--end-of-options', 'main',
    ]);
  });

  it('names the branch to rebase when it is not the current one', () => {
    expect(rebaseArgs({ upstream: 'main', branch: 'feature' })).toEqual([
      'rebase', '--no-autostash', '--end-of-options', 'main', 'feature',
    ]);
  });
});

/** @covers REQ-APL-040 */
describe('UT-APL-040 — Rebase proposes the remote default branch', () => {
  it('reads origin/HEAD\'s target as a short remote-tracking name', () => {
    expect(remoteHeadArgs()).toEqual(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  });

  it('proposes origin/HEAD\'s target, then the upstream, then nothing', () => {
    expect(rebaseDefault('origin/main\n', 'origin/feature')).toBe('origin/main');
    expect(rebaseDefault('', 'origin/feature')).toBe('origin/feature');
    expect(rebaseDefault(null, null)).toBe('');
  });

  it('never proposes a local branch: an answer that is not remote-tracking is passed over', () => {
    expect(rebaseDefault('main', 'origin/feature')).toBe('origin/feature');
  });

  it('is what the Rebase prompt starts with', () => {
    const source = readFileSync(join(ROOT, 'src', 'apply', 'apply.ts'), 'utf8');
    expect(source).toMatch(/value: rebaseDefault\(/);
    expect(source).toMatch(/remoteHeadArgs\(\)/);
  });
});

/** @covers REQ-APL-041 */
describe('UT-APL-041 — the rebase options say which git option they are', () => {
  it('puts the git option of every rebase row in its grey description, the sentence staying the label', () => {
    const rows = REBASE_OPTIONS.map((option) => optionRow(option, null));
    expect(rows.map((row) => row.label)).toEqual(REBASE_OPTIONS.map((option) => option.description));
    expect(Object.fromEntries(rows.map((row) => [row.id, row.description]))).toEqual({
      onto: '--onto <new base>', interactive: '--interactive', updateRefs: '--update-refs',
      rebaseMerges: '--rebase-merges', switchBranch: '<branch>', keepEmpty: '--keep-empty',
      root: '--root', autosquash: '--autosquash',
    });
  });

  it('does the same for the merge rows, and keeps a reason underneath', () => {
    const rows = MERGE_OPTIONS.map((option) => optionRow(option, null));
    expect(rows.every((row) => row.description.startsWith('-'))).toBe(true);
    expect(rows.find((row) => row.id === 'message').description).toBe('-m <message>');
    expect(optionRow(REBASE_OPTIONS[2], 'needs git 2.38')).toMatchObject({ description: '--update-refs', detail: 'needs git 2.38', reason: 'needs git 2.38' });
  });

  it('names the --no-autostash every rebase from the dialog passes', () => {
    // git's autostash gives the staging back unstaged; the dialog offers Stash and Continue instead.
    expect(render(REBASE_PLACEHOLDER)).toBe('Select none for the ordinary behaviour; it runs with --no-autostash, and uncommitted changes are offered Stash and Continue');
    expect(rebaseArgs({ upstream: 'main' })).toEqual(['rebase', '--no-autostash', '--end-of-options', 'main']);
    expect(rebaseArgs({ upstream: 'main', options: ['interactive'] }).slice(0, 3)).toEqual(['rebase', '--no-autostash', '--interactive']);
  });

  it('is the picker the dialogs use', () => {
    const source = readFileSync(join(ROOT, 'src', 'apply', 'apply.ts'), 'utf8');
    expect(source).toMatch(/options\.map\(\(option\) => optionRow\(option, unavailable\(option\)\)\)/);
    expect(source).toMatch(/localise\(REBASE_PLACEHOLDER\)/);
  });
});

describe('UT-APL-010 — an option this git cannot run says why', () => {
  const updateRefs = REBASE_OPTIONS.find((option) => option.id === 'updateRefs');
  it('refuses --update-refs before git 2.38, and names both versions', () => {
    expect(render(unavailableReason(updateRefs, { major: 2, minor: 37, patch: 4 }))).toBe('Needs git 2.38 or later; this is git 2.37.4.');
    expect(unavailableReason(updateRefs, { major: 2, minor: 38, patch: 0 })).toBeNull();
    expect(unavailableReason(updateRefs, { major: 3, minor: 0, patch: 0 })).toBeNull();
    expect(unavailableReason(updateRefs, { major: 1, minor: 99, patch: 0 })).not.toBeNull();
  });
  it('leaves every other option alone, and an unknown version is not a reason', () => {
    for (const option of REBASE_OPTIONS.filter((each) => each.id !== 'updateRefs')) {
      expect(unavailableReason(option, { major: 2, minor: 0, patch: 0 })).toBeNull();
    }
    expect(unavailableReason(updateRefs, null)).toBeNull();
  });
});

describe('UT-APL-010 — the rebase editor cannot show --rebase-merges rows', () => {
  it('refuses the pair, and only the pair', () => {
    expect(editorCannotShowMerges(['interactive', 'rebaseMerges'])).toBe(true);
    expect(editorCannotShowMerges(['interactive'])).toBe(false);
    expect(editorCannotShowMerges(['rebaseMerges', 'autosquash'])).toBe(false);
    expect(render(EDITOR_CANNOT_SHOW_MERGES)).toContain('Recreate commits topology');
  });
});

/** @covers REQ-APL-011, REQ-APL-012, REQ-APL-013 */
describe('UT-APL-011 — a paused rebase', () => {
  it('offers exactly continue, skip and abort — from WP-0.5, not from a second list', () => {
    // These live in `core/repository/operation.ts`, where the in-progress indicator reads
    // them. This package deliberately adds no copy: REQ-APL-011 says the three must be
    // offered *from the indicator*, which is already what that module feeds.
    const rebase = describeOperation('rebase');
    expect(rebase.actions).toEqual(['continue', 'skip', 'abort']);
    expect(rebase.labels.continue).toBe('Continue Rebase');
    expect(rebase.labels.skip).toBe('Skip Commit');
    expect(rebase.labels.abort).toBe('Abort Rebase');
    expect(operationArgs('rebase', 'continue')).toEqual(['rebase', '--continue']);
  });

  it('offers no rebase action the requirement does not name', () => {
    expect(operationArgs('rebase', 'continue')).not.toBe(null);
    // And merge, which has only one — a merge cannot be skipped.
    expect(describeOperation('merge').actions).toEqual(['abort']);
    expect(operationArgs('merge', 'skip')).toBe(null);
  });

  it('warns about rebasing published commits in the specification\'s words', () => {
    expect(PUBLISHED_REBASE_WARNING).toContain('already pushed to a protected branch');
    expect(PUBLISHED_REBASE_WARNING).toContain('would duplicate commits');
    expect(PUBLISHED_REBASE_CHOICES.proceed).toBe('Rebase Anyway');
  });

  it('asks about rolling back the roots that succeeded, naming them', () => {
    // An abort that silently leaves two of three repositories rebased is a state nobody
    // asked for and nobody can see.
    expect(render(abortRollbackQuestion('sdk', ['app'])))
      .toBe('Do you want to rollback the successful rebase in app?');
    expect(render(abortRollbackQuestion('sdk', ['app', 'docs'])))
      // "app and docs", not "app, docs": the roots are a list the adapter renders with
      // Intl.ListFormat, which is what makes it read correctly in languages that do not
      // join lists with commas.
      .toBe('Abort rebase in sdk only or also rollback rebase in app and docs?');
    expect(Object.values(ABORT_ROLLBACK_CHOICES)).toEqual(['Abort Only', 'Abort and Rollback']);
  });
});

/** @covers REQ-APL-020 */
describe('UT-APL-020 — cherry-picking in order', () => {
  it('asks git to sort the selection oldest-first', () => {
    // Measured on git 2.55: given (third, first, second), this returns first, second,
    // third. The first probe of it was misleading — three commits made in the same second
    // sort arbitrarily, which looked like the flag not working.
    expect(orderCommitsArgs(['c', 'a', 'b'])).toEqual([
      'rev-list', '--no-walk=sorted', '--reverse', '--end-of-options', 'c', 'a', 'b',
    ]);
  });

  it('applies the selection in one invocation', () => {
    expect(cherryPickArgs({ commits: ['a', 'b'], version: { major: 2, minor: 45, patch: 0 } })).toEqual([
      'cherry-pick', '--empty=drop', '--end-of-options', 'a', 'b',
    ]);
  });

  it('reports progress in the specification\'s words', () => {
    expect(render(cherryPickProgress('fix the thing', 2, 3))).toBe("Cherry-Picking 'fix the thing' (2/3)");
  });
});

/** @covers REQ-APL-021, REQ-APL-022, REQ-APL-023, REQ-APL-024 */
describe('UT-APL-021 — the cherry-picked-from trailer', () => {
  it('asks git for it with -x', () => {
    expect(cherryPickArgs({ commits: ['a'], reference: true })).toContain('-x');
    expect(cherryPickArgs({ commits: ['a'] })).not.toContain('-x');
  });

  it('knows what git writes, verbatim', () => {
    // Measured on git 2.55: the trailer is the full 40-character sha, not an abbreviation.
    expect(cherryPickTrailer('59f0303efe6b888555ac4333c3714af8e870a6f1'))
      .toBe('(cherry picked from commit 59f0303efe6b888555ac4333c3714af8e870a6f1)');
  });

  it('defaults to on for a protected-branch commit, and lets the setting win', () => {
    expect(referenceByDefault(true, 'protectedBranches')).toBe(true);
    expect(referenceByDefault(false, 'protectedBranches')).toBe(false);
    expect(referenceByDefault(false, 'always')).toBe(true);
    expect(referenceByDefault(true, 'never')).toBe(false);
    expect(referenceByDefault(true, null)).toBe(true);
    expect(referenceByDefault(false, null)).toBe(false);
    expect(referenceByDefault(false, true)).toBe(true);
    expect(referenceByDefault(true, false)).toBe(false);
  });

  it('reads "protected" from the remote branches holding a picked commit', () => {
    const isProtected = (branch) => branch === 'main' || branch.startsWith('release/');
    expect(pushedToProtected(['origin/main', 'origin/HEAD'], isProtected)).toBe(true);
    expect(pushedToProtected(['upstream/release/2.0'], isProtected)).toBe(true);
    expect(pushedToProtected(['origin/feature/x', 'origin/HEAD'], isProtected)).toBe(false);
    expect(pushedToProtected([], isProtected)).toBe(false);
  });

  it('skips an empty pick on git 2.45 and later, with no setting to ask (REQ-APL-022)', () => {
    expect(cherryPickArgs({ commits: ['a'], version: { major: 2, minor: 45, patch: 0 } })).toEqual(['cherry-pick', '--empty=drop', '--end-of-options', 'a']);
    expect(cherryPickArgs({ commits: ['a'], reference: true, version: { major: 2, minor: 45, patch: 0 } })).not.toContain('--allow-empty');
    expect(settingProperties(manifest)['gongjubao.cherryPick.onEmpty']).toBeUndefined();
  });

  it('leaves --empty=drop out below git 2.45, where cherry-pick refuses it with a usage error', () => {
    // Measured on 2.25.0, 2.26.0, 2.29.0 and 2.44.4: exit 129, nothing applied. Without the flag git stops on a
    // pick made empty ("The previous cherry-pick is now empty"), and the in-progress indicator offers Skip.
    for (const minor of [25, 29, 44]) {
      expect(cherryPickArgs({ commits: ['a'], version: { major: 2, minor, patch: 0 } }), `2.${minor}`).toEqual(['cherry-pick', '--end-of-options', 'a']);
    }
    expect(cherryPickArgs({ commits: ['a'], version: null })).toEqual(['cherry-pick', '--end-of-options', 'a']);
    expect(cherryPickArgs({ commits: ['a'], version: { major: 2, minor: 56, patch: 0 } })).toContain('--empty=drop');
  });

  it('offers continue and abort from the indicator, not from a second list (REQ-APL-023)', () => {
    const pick = describeOperation('cherry-pick');
    expect(pick.labels.continue).toBe('Continue Cherry-Pick');
    expect(pick.labels.abort).toBe('Abort Cherry-Pick');
    expect(operationArgs('cherry-pick', 'abort')).toEqual(['cherry-pick', '--abort']);
  });

});

/** @covers REQ-APL-030, REQ-APL-031, REQ-APL-032, REQ-APL-033 */
describe('UT-APL-030 — reverting', () => {
  it('reverts without consulting protected branches, because it rewrites nothing', () => {
    // The requirement is explicit: revert creates an inverse commit and leaves the
    // original in history, so it is available on a pushed commit and on a protected
    // branch. Nothing here reads `protectedBranches`.
    expect(revertArgs({ commits: ['a1b2c3d'] })).toEqual(['revert', '--end-of-options', 'a1b2c3d']);
  });

  it('takes a multi-select', () => {
    expect(revertArgs({ commits: ['a', 'b', 'c'] })).toEqual([
      'revert', '--end-of-options', 'a', 'b', 'c',
    ]);
  });

  it('reads a commit parents from git own format', () => {
    // `git log -1 --format=%P` — measured: `6422cd6 116bd2f` for a merge.
    expect(parentsArgs('a1b2c3d')).toEqual(['log', '-1', '--format=%P', '--end-of-options', 'a1b2c3d']);
    expect(parseParents('6422cd6 116bd2f\n')).toEqual(['6422cd6', '116bd2f']);
    expect(parseParents('6422cd6\n')).toEqual(['6422cd6']);
    expect(parseParents('\n')).toEqual([]);
  });

  it('recognises a merge commit by its parents', () => {
    expect(isMergeCommit(['a', 'b'])).toBe(true);
    expect(isMergeCommit(['a'])).toBe(false);
    expect(isMergeCommit([])).toBe(false);
  });

  it('asks which parent is the mainline, describing both (REQ-APL-031)', () => {
    // Git refuses to revert a merge without `-m <n>`, and `<n>` is an index the user has
    // no way to guess from the error.
    const choices = mainlineChoices(['6422cd6', '116bd2f'], ['on main', 'feature work']);
    expect(choices).toHaveLength(2);
    expect(choices[0].mainline).toBe(1);
    expect(choices[0].label).toContain('6422cd6');
    expect(choices[0].description).toContain('the branch the merge was made on');
    expect(choices[1].mainline).toBe(2);
    expect(choices[1].description).toContain('merged in');
  });

  it('passes the mainline as git expects it', () => {
    expect(revertArgs({ commits: ['a'], mainline: 2 })).toEqual([
      'revert', '-m', '2', '--end-of-options', 'a',
    ]);
  });

  it('offers abort from the indicator (REQ-APL-032)', () => {
    expect(describeOperation('revert').labels.abort).toBe('Abort Revert');
    expect(operationArgs('revert', 'abort')).toEqual(['revert', '--abort']);
  });

});

/**
 * Revert's remaining argv shapes and the mainline picker's missing-subject case.
 *
 * @covers REQ-APL-030, REQ-APL-031
 *
 * `--no-commit` and the `subjects[index] ?? ''` fallback are the
 * two branches the other cases leave uncovered in `src/core/apply/pick.ts`. The second is the one that
 * matters — the subjects come from a separate `git log`, so a merge whose second parent
 * is missing from that read must still produce a row a user can pick, not `undefined`.
 */
describe('UT-APL-031 — reverting a merge, and the parent question', () => {
  it('stages the revert without committing when asked', () => {
    expect(revertArgs({ commits: ['abc'], noCommit: true }))
      .toEqual(['revert', '--no-commit', '--end-of-options', 'abc']);
    expect(revertArgs({ commits: ['abc'], noCommit: false })).not.toContain('--no-commit');
    expect(revertArgs({ commits: ['abc'] })).toEqual(['revert', '--end-of-options', 'abc']);
  });

  it('reverts several commits in one invocation, keeping the order given', () => {
    expect(revertArgs({ commits: ['a', 'b', 'c'] }))
      .toEqual(['revert', '--end-of-options', 'a', 'b', 'c']);
  });

  it('names the mainline first and puts -m before the option guard', () => {
    // `-m` takes its value immediately; emitting it after `--end-of-options` would make
    // git read the number as a revision.
    const argv = revertArgs({ commits: ['abc'], mainline: 2 });
    expect(argv).toEqual(['revert', '-m', '2', '--end-of-options', 'abc']);
    expect(argv.indexOf('-m')).toBeLessThan(argv.indexOf('--end-of-options'));
  });

  it('reads no parents from an empty log line, and calls that not a merge', () => {
    // The root commit has no parents at all: `%P` is empty, and asking which side to keep
    // would be asking about a merge that is not one.
    expect(parseParents('')).toEqual([]);
    expect(parseParents('   \n')).toEqual([]);
    expect(isMergeCommit(parseParents(''))).toBe(false);
    expect(isMergeCommit(parseParents('aaaa'))).toBe(false);
    expect(isMergeCommit(parseParents('aaaa bbbb'))).toBe(true);
  });

  it('splits parents on any run of whitespace, including a trailing newline', () => {
    expect(parseParents('aaaa bbbb\n')).toEqual(['aaaa', 'bbbb']);
    expect(parseParents('aaaa  bbbb')).toEqual(['aaaa', 'bbbb']);
  });

  it('offers no choice where there is nothing to choose between', () => {
    expect(mainlineChoices([], [])).toEqual([]);
  });

  it('still labels a parent whose subject was not read', () => {
    // Subjects come from a second `git log`; one short answer must not produce a row
    // reading "bbbbbbb undefined".
    const choices = mainlineChoices(['aaaaaaaaaa', 'bbbbbbbbbb'], ['first parent']);
    expect(choices[0]).toMatchObject({ mainline: 1, label: 'aaaaaaa  first parent' });
    expect(choices[1].mainline).toBe(2);
    expect(choices[1].label).toBe('bbbbbbb');
    expect(choices[1].label).not.toContain('undefined');
  });

  it('describes the first parent as the side kept, and the rest as merged in', () => {
    const [first, second] = mainlineChoices(['a', 'b'], ['x', 'y']);
    expect(first.description).toContain('the branch the merge was made on');
    expect(second.description).toContain('the branch that was merged in');
  });
});
