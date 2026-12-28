import { describe, it, expect } from 'vitest';
import {
  conflictKind, conflictLabel, actionsFor, acceptArgs, acceptDeletionArgs, resolveArgs,
  CONFLICT_LABELS,
} from '../src/core/conflicts/types.ts';
import { sidesFor, columnTitles } from '../src/core/conflicts/sides.ts';
import { parseUnmerged, kindOfStages, withoutMarkerLabels, GITLINK } from '../src/core/conflicts/unmerged.ts';
import {
  framingFor, unstashFraming, uncommittedFraming, paneTitles, continueTooltip, canContinue,
  mergedWithConflicts, notedSource, sourceFraming, actionRow,
  UNSTAGED_READ, unstagedPaths, refusedForUnstaged, continueNeedsStaged, unstagedRefusal, stageUnstagedArgs, stashUnstagedArgs, restoreDiffArgs, RESTORE_APPLY, restoreCommand, operationNoun,
} from '../src/core/conflicts/framing.ts';
import { continueArgs, CONTINUE_ENV, rowsNeedingEditor } from '../src/core/repository/operation.ts';
import { render } from './render.mjs';
import { shownText } from '../src/core/l10n/shown.ts';
import { parseStatus } from '../src/core/repository/status.ts';
import { entriesFor } from '../src/core/changes/from-status.ts';

/** @covers REQ-CNF-002 */
describe('UT-CNF-002 — conflict types are named, and not all of them are text', () => {
  it('maps git\'s measured codes to the reference implementation\'s vocabulary', () => {
    // Measured on git 2.55 from one merge that produced each: UU, AA, DU, UD.
    expect(conflictLabel('UU')).toBe('both modified');
    expect(conflictLabel('AA')).toBe('both added');
    expect(conflictLabel('DD')).toBe('both deleted');
    expect(conflictLabel('DU')).toBe('deleted by you');
    expect(conflictLabel('UD')).toBe('deleted by them');
  });

  it('uses exactly the reference implementation\'s five names', () => {
    expect(Object.values(CONFLICT_LABELS).sort())
      .toEqual(['both added', 'both deleted', 'both modified', 'deleted by you', 'deleted by them'].sort());
  });

  it('does not offer a text merge where there is no text to merge', () => {
    // REQ-CNF-002 forbids presenting add/add and delete/modify as ordinary content
    // conflicts: the three-way merge does not apply, and a merge tool would open on nothing.
    expect(actionsFor('deleted-by-you').merge).toBeNull();
    expect(actionsFor('deleted-by-them').merge).toBeNull();
    expect(actionsFor('both-added').merge).toBeNull();
    expect(actionsFor('both-deleted').merge).toBeNull();
    // The control: an ordinary content conflict does offer it.
    expect(actionsFor('both-modified').merge).toBe('Merge');
  });

  it('offers Keep Deleted / Keep Modified for a delete/modify', () => {
    // The acceptance verbatim.
    const weDeleted = actionsFor('deleted-by-you');
    expect(weDeleted.yours).toBe('Keep Deleted');
    expect(weDeleted.theirs).toBe('Keep Modified');
    // And the mirror image, so the labels follow the side that actually deleted.
    const theyDeleted = actionsFor('deleted-by-them');
    expect(theyDeleted.yours).toBe('Keep Modified');
    expect(theyDeleted.theirs).toBe('Keep Deleted');
  });

  it('keeps the raw code through the status parser', () => {
    // The parser used to discard it, which left nothing to tell the kinds apart.
    const status = parseStatus(['u UU N... 100644 100644 100644 100644 aaa bbb ccc both.txt']);
    expect(status.entries[0].conflict).toBe('UU');
    expect(status.entries[0].staged).toBe('unmerged');
  });
});

/** @covers REQ-CNF-003 */
describe('UT-CNF-003 — resolving takes one side wholesale', () => {
  it('is checkout plus add, as the requirement spells it', () => {
    expect(acceptArgs('theirs', ['a.txt', 'b.txt'])).toEqual([
      ['checkout', '--theirs', '--', 'a.txt', 'b.txt'],
      ['add', '--', 'a.txt', 'b.txt'],
    ]);
  });

  it('takes a path list, so a multi-selection is not a loop', () => {
    // The acceptance: "Accept Theirs on five files stages all five."
    const five = ['1', '2', '3', '4', '5'];
    const [checkout, add] = acceptArgs('theirs', five);
    for (const path of five) {
      expect(checkout).toContain(path);
      expect(add).toContain(path);
    }
  });

  it('omits --end-of-options from add and checkout', () => {
    // Measured: `git add --end-of-options -- <path>` is
    // `fatal: pathspec '--' did not match any files`; `git checkout --end-of-options -- <path>` is
    // `fatal: invalid reference: --end-of-options` on git 2.25 to 2.29 (UT-CI-003). `--` protects the paths.
    expect(acceptArgs('ours', ['a']).find((args) => args[0] === 'add')).not.toContain('--end-of-options');
    expect(acceptArgs('ours', ['a']).find((args) => args[0] === 'checkout')).not.toContain('--end-of-options');
  });

  it('omits --end-of-options from rm as well as add', () => {
    // The two whose primary operand is a pathspec. Measured: `git rm --end-of-options -f --
    // <path>` reads even `-f` as a pathspec, which is what shows the terminator ends option
    // parsing completely rather than merely protecting the operand.
    expect(acceptDeletionArgs(['p'])).toEqual([['rm', '-f', '--', 'p']]);
    expect(acceptDeletionArgs(['p'])[0]).not.toContain('--end-of-options');
  });

  it('removes rather than checks out the side that deleted the file', () => {
    // Measured: `git checkout --ours` on a `DU` path is
    // `error: path '<p>' does not have our version`, so the deleting side has nothing to
    // check out and `git rm` is the only way to take it.
    expect(resolveArgs('deleted-by-you', 'yours', ['gone.txt'])).toEqual(acceptDeletionArgs(['gone.txt']));
    expect(resolveArgs('deleted-by-them', 'theirs', ['gone.txt'])).toEqual(acceptDeletionArgs(['gone.txt']));
  });

  it('checks out the side that still has the file', () => {
    // The control on the pair above: the surviving side is taken the ordinary way.
    expect(resolveArgs('deleted-by-you', 'theirs', ['p'])[0][1]).toBe('--theirs');
    expect(resolveArgs('deleted-by-them', 'yours', ['p'])[0][1]).toBe('--ours');
    expect(resolveArgs('both-modified', 'yours', ['p'])[0][1]).toBe('--ours');
  });

  it('reads what the index says is unmerged now, and the kind from its stages', () => {
    // `ls-files -u -z`: a stale row is a path that is no longer in it.
    const listed = [
      '100644 aaaa 1\tf', '100644 bbbb 2\tf', '100644 cccc 3\tf',
      '100644 dddd 1\tdu', '100644 eeee 3\tdu',
      '160000 1111 1\tsub', '160000 2222 2\tsub', '160000 3333 3\tsub',
      '100644 ffff 2\tsp ace \"q\"', '100644 9999 3\tsp ace \"q\"', '',
    ].join('\0');
    const unmerged = parseUnmerged(listed);
    expect([...unmerged.keys()].sort()).toEqual(['du', 'f', 'sp ace \"q\"', 'sub']);
    expect(kindOfStages(unmerged.get('f'))).toBe('both-modified');
    expect(kindOfStages(unmerged.get('du'))).toBe('deleted-by-you');
    expect(kindOfStages(unmerged.get('sp ace \"q\"'))).toBe('both-added');
    expect(unmerged.get('sub')[3]).toEqual({ mode: GITLINK, sha: '3333' });
    expect(parseUnmerged('')).toEqual(new Map());
  });

  it('compares conflict markers without the labels git wrote after them', () => {
    const git = 'a\n<<<<<<< HEAD\nOURS\n||||||| merged common ancestors\nbase\n=======\nTHEIRS\n>>>>>>> other\nc\n';
    const ours = 'a\n<<<<<<< ours\nOURS\n||||||| base\nbase\n=======\nTHEIRS\n>>>>>>> theirs\nc\n';
    expect(withoutMarkerLabels(git)).toBe(withoutMarkerLabels(ours));
    // The control: a line the user changed still differs.
    expect(withoutMarkerLabels(git.replace('OURS', 'OURS edited'))).not.toBe(withoutMarkerLabels(ours));
  });
});

/** @covers REQ-CNF-004 */
describe('UT-CNF-004 — Yours and Theirs name their refs, and rebase inverts them', () => {
  const base = { branch: 'main', rebaseHeadName: null, rebaseOnto: null, incoming: null };

  it('names main as Yours and feature as Theirs during a rebase', () => {
    // REQ-CNF-004's acceptance, verbatim. Measured: rebasing `feature` onto `main`,
    // `git checkout --ours` produced main's content and `--theirs` produced feature's.
    const sides = sidesFor({
      ...base, operation: 'rebase', branch: null,
      rebaseHeadName: 'refs/heads/feature', rebaseOnto: 'main',
    });
    expect(sides.yours).toBe('main');
    expect(sides.theirs).toBe('feature');
  });

  it('does not fall back to the current branch during a rebase', () => {
    // The defect this exists to prevent. HEAD is detached throughout a rebase, so "the
    // branch I am on" is not merely wrong — it is unavailable.
    const sides = sidesFor({
      ...base, operation: 'rebase', branch: null,
      rebaseHeadName: 'refs/heads/feature', rebaseOnto: 'main',
    });
    expect(sides.yours).not.toBe('feature');
  });

  it('uses the current branch for a merge, where that is right', () => {
    // The control: measured, a merge keeps HEAD on `main` and ours is `main`.
    expect(sidesFor({ ...base, operation: 'merge', incoming: 'feature' }))
      .toEqual({ yours: 'main', theirs: 'feature' });
  });

  it('uses the picked commit for a cherry-pick', () => {
    expect(sidesFor({ ...base, operation: 'cherry-pick', incoming: 'abc1234' }).theirs).toBe('abc1234');
  });

  it('interpolates the ref into the reference implementation\'s column headings', () => {
    expect(columnTitles({ yours: 'main', theirs: 'feature' }))
      .toEqual({ yours: 'Yours (main)', theirs: 'Theirs (feature)' });
  });
});

/** @covers REQ-CNF-030 */
describe('UT-CNF-030 — the framing says which operation, in that operation\'s words', () => {
  const base = { commit: 'abc1234', author: 'Ada', subject: 'feature', other: 'main' };

  it('names the commit and its author for a cherry-pick and a revert', () => {
    // The acceptance: "A cherry-pick conflict names the cherry-picked commit and its author."
    expect(render(framingFor({ ...base, operation: 'cherry-pick' })))
      .toBe('Conflicts during cherry-picking commit abc1234');
    expect(render(framingFor({ ...base, operation: 'revert' }))).toContain('made by Ada');
  });

  it('names the stash for an unstash', () => {
    expect(render(unstashFraming('stash@{0}'))).toBe('Conflicts during unstashing stash@{0}');
  });

  it('uses distinct wording per operation, never one generic sentence', () => {
    // REQ-CNF-030: "A generic 'there are conflicts' message is not acceptable."
    const sentences = ['merge', 'cherry-pick', 'revert', 'rebase'].map((operation) =>
      render(framingFor({ ...base, operation })));
    expect(new Set(sentences).size).toBe(sentences.length);
  });

  it('uses the reference implementation\'s rebase and pane wording', () => {
    expect(render(framingFor({ ...base, operation: 'rebase' })))
      .toBe('Merge conflicts detected. Resolve them before continuing rebase.');
    // Keyed by git's side: during a rebase *theirs* is the commit being replayed.
    const shown = (titles) => ({ ours: titles.ours && render(titles.ours), theirs: titles.theirs && render(titles.theirs) });
    expect(shown(paneTitles({ ...base, operation: 'rebase', source: null })))
      .toEqual({ ours: 'Already rebased commits', theirs: 'Rebasing feature from main' });
    expect(shown(paneTitles({ ...base, operation: 'none', source: { kind: 'unstash', stash: 'stash@{0}' } })))
      .toEqual({ ours: 'Local changes', theirs: 'Changes from stash' });
    expect(shown(paneTitles({ ...base, operation: 'none', source: { kind: 'restore', operation: 'pull', from: 'origin/main' } })))
      .toEqual({ ours: 'Changes from remote', theirs: 'Your uncommitted changes' });
    // A checkout's other side is a branch, not the remote: only the stash side is named.
    expect(shown(paneTitles({ ...base, operation: 'none', source: { kind: 'restore', operation: 'checkout', from: 'feature' } })))
      .toEqual({ ours: undefined, theirs: 'Your uncommitted changes' });
    // A merge has no titles of its own here, so the view keeps REQ-CNF-010's.
    expect(paneTitles({ ...base, operation: 'merge', source: null })).toEqual({});
  });

  it('names the noted source only while every conflicted path is one it left', () => {
    const note = { source: { kind: 'unstash', stash: 'stash@{1}' }, paths: ['a.txt', 'b.txt'] };
    expect(notedSource(note, ['a.txt'])).toEqual(note.source);
    expect(notedSource(note, ['a.txt', 'c.txt'])).toBeNull();
    expect(notedSource(note, [])).toBeNull();
    expect(notedSource(undefined, ['a.txt'])).toBeNull();
    expect(render(sourceFraming(note.source))).toBe('Conflicts during unstashing stash@{1}');
    expect(render(sourceFraming({ kind: 'restore', operation: 'update', from: 'origin/main' })))
      .toBe('Uncommitted changes that were saved before update have conflicts with files from origin/main');
  });

  it('uses the verified title template and the uncommitted-changes sentence', () => {
    expect(render(mergedWithConflicts('Rebase'))).toBe('Rebase Merged with Conflicts');
    expect(render(uncommittedFraming('rebase', 'main')))
      .toBe('Uncommitted changes that were saved before rebase have conflicts with files from main');
  });
});

/** @covers REQ-CNF-031 */
describe('UT-CNF-031 — Continue waits until nothing is unresolved', () => {
  it('is disabled while a conflict remains, and names the count', () => {
    // The acceptance: "With two of three files resolved, Continue is disabled and says
    // '1 unresolved file'."
    expect(canContinue(1)).toBe(false);
    expect(render(continueTooltip(1))).toBe('1 unresolved file');
    expect(render(continueTooltip(9))).toBe('9 unresolved files');
  });

  it('is enabled, with no tooltip, once everything is staged', () => {
    expect(canContinue(0)).toBe(true);
    expect(continueTooltip(0)).toBeNull();
  });
});

/** @covers REQ-CNF-050 */
describe('UT-CNF-050 — a Continue git refuses over unstaged changes names the files', () => {
  it('is checked for a rebase only, which is the one git refuses (git 2.56, measured)', () => {
    expect(continueNeedsStaged('rebase')).toBe(true);
    for (const kind of ['merge', 'cherry-pick', 'revert', 'none']) expect(continueNeedsStaged(kind)).toBe(false);
  });

  it('reads the tracked files changed in the working tree with status, untracked files and submodules left out as git leaves them out', () => {
    // status, not `diff --name-only`: diff, measured, is wrong both ways
    // (diff.autoRefreshIndex=false, core.autocrlf set after the commit) and writing the index.
    expect(UNSTAGED_READ).toEqual(['status', '--porcelain=v2', '-z', '--untracked-files=no', '--ignore-submodules=all']);
  });

  it('takes 1, 2 and u records whose working-tree column is not ".", a rename by its new path', () => {
    const h = '0'.repeat(40);
    const output = [
      `1 .M N... 100644 100644 100644 ${h} ${h} d.txt`,
      `1 M. N... 100644 100644 100644 ${h} ${h} staged only.txt`,
      `1 MM N... 100644 100644 100644 ${h} ${h} a file with spaces.txt`,
      `2 RM N... 100644 100644 100644 ${h} ${h} R100 new name.txt`, 'old name.txt',
      `2 R. N... 100644 100644 100644 ${h} ${h} R100 renamed clean.txt`, '1 .M looks like a record.txt',
      `u UU N... 100644 100644 100644 100644 ${h} ${h} ${h} both.txt`,
      `1 .D N... 100644 100644 000000 ${h} ${h} gone.txt`,
      '# branch.oid abc', '? untracked.txt', '',
    ].join('\0');
    expect(unstagedPaths(output)).toEqual(['d.txt', 'a file with spaces.txt', 'new name.txt', 'both.txt', 'gone.txt']);
    expect(unstagedPaths('')).toEqual([]);
  });

  it('stages or stashes exactly the named files after --, literal either way, the index kept for the stash', () => {
    const paths = ['d.txt', '*.txt', '-e f', ':(glob)x'];
    const literal = [':(literal)d.txt', ':(literal)*.txt', ':(literal)-e f', ':(literal):(glob)x'];
    // add runs under the executor's GIT_LITERAL_PATHSPECS=1, stash push with magic on (pathspecEnvFor).
    expect(stageUnstagedArgs(paths)).toEqual(['add', '--', ...paths]);
    // --keep-index: without it a resolved file's staged resolution went back to HEAD (git 2.56, measured).
    expect(stashUnstagedArgs('gongjubao: continue repo', paths)).toEqual(['stash', 'push', '--keep-index', '-m', 'gongjubao: continue repo', '--', ...literal]);
  });

  it('restores only the entry\'s unstaged delta, its index to its worktree tree, with every diff setting spelled out', () => {
    // -U3: under diff.context=0 the patch had no context and `git apply` refused it.
    expect(restoreDiffArgs('abc', ['d.txt', '-e f'])).toEqual(['diff', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3',
      '--src-prefix=a/', '--dst-prefix=b/', '--end-of-options', 'abc^2', 'abc', '--', 'd.txt', '-e f']);
    expect(RESTORE_APPLY).toEqual(['apply', '--whitespace=nowarn']);
  });

  const HASH = '0123456789abcdef0123456789abcdef01234567';
  const lines = (...given) => restoreCommand(...given).map((each) => each.line);

  it('gives the restore by hand as the code runs it, at the repository root, with the patch in a file and no pipe', () => {
    // Without -C, run from a subdirectory it restored only the files under it and exited 0. Windows PowerShell 5.1 changes the bytes in a pipe.
    expect(lines(HASH, '/work/my repo', '/work/main/.git/worktrees/my repo', 'linux')).toEqual([
      `git -C '/work/my repo' --no-pager diff '--output=/work/main/.git/worktrees/my repo/gongjubao-restore-${HASH}.patch' --binary --no-color --no-ext-diff --no-textconv --no-renames -U3 --src-prefix=a/ --dst-prefix=b/ '${HASH}^2' ${HASH}`,
      `git -C '/work/my repo' apply --whitespace=nowarn '/work/main/.git/worktrees/my repo/gongjubao-restore-${HASH}.patch'`]);
  });

  it('a root with a backtick, $( ) or a quote is pasted as itself in a POSIX shell, never run', () => {
    const root = "/w/it's $(touch pwned) `id` $HOME";
    // Inside '…' sh expands nothing; a `'` closes, is escaped, and reopens (sh reads this back as the root, measured).
    const quoted = "/w/it'\\''s $(touch pwned) `id` $HOME";
    const [diff, apply] = lines(HASH, root, `${root}/.git`, 'darwin');
    expect(diff.startsWith(`git -C '${quoted}' --no-pager diff '--output=${quoted}/.git/`)).toBe(true);
    expect(apply).toBe(`git -C '${quoted}' apply --whitespace=nowarn '${quoted}/.git/gongjubao-restore-${HASH}.patch'`);
  });

  it('on Windows double quotes, which PowerShell, cmd and Git Bash read, and no command for a path that one of them expands', () => {
    expect(restoreCommand(HASH, 'C:/w/$(calc)', 'C:/w/$(calc)/.git', 'win32')).toContainEqual({ unsafe: 'C:/w/$(calc)' });
    // A linked worktree: the root is safe, its git directory is not.
    const file = `C:/m/$(calc)/.git/worktrees/w/gongjubao-restore-${HASH}.patch`;
    expect(restoreCommand(HASH, 'C:/w', 'C:/m/$(calc)/.git/worktrees/w', 'win32')).toEqual([{ unsafe: `--output=${file}` }, { unsafe: file }]);
    expect(lines(HASH, 'C:\\work\\my repo', 'C:\\work\\my repo/.git', 'win32')).toEqual([
      `git -C "C:\\work\\my repo" --no-pager diff "--output=C:\\work\\my repo/.git/gongjubao-restore-${HASH}.patch" --binary --no-color --no-ext-diff --no-textconv --no-renames -U3 --src-prefix=a/ --dst-prefix=b/ "${HASH}^2" ${HASH}`,
      `git -C "C:\\work\\my repo" apply --whitespace=nowarn "C:\\work\\my repo/.git/gongjubao-restore-${HASH}.patch"`]);
  });

  it('names the operation inside a sentence', () => {
    expect(['rebase', 'merge', 'cherry-pick', 'revert'].map((kind) => render(operationNoun(kind)))).toEqual(['the rebase', 'the merge', 'the cherry-pick', 'the revert']);
  });

  it("recognises git's own line for the refusal on stdout, where git 2.56 writes it, and on stderr", () => {
    const line = 'You must edit all merge conflicts and then\nmark them as resolved using git add\n';
    expect(refusedForUnstaged({ stdout: line, stderr: '' })).toBe(true);
    expect(refusedForUnstaged({ stdout: '', stderr: line })).toBe(true);
    expect(refusedForUnstaged({ stdout: '', stderr: 'error: could not apply 1234567... topic' })).toBe(false);
    expect(refusedForUnstaged({ stdout: '', stderr: '' })).toBe(false);
  });

  it('names one file, three, and three of five with the rest counted, in DESIGN D7\'s "not started" shape', () => {
    expect(render(unstagedRefusal('Continue Rebase', ['d.txt']))).toBe(
      'Continue Rebase was not started: git needs every change staged, and d.txt has changes that are not. Stage and Continue adds them to the commit; Stash and Continue sets them aside and puts them back afterwards. Nothing was changed.');
    expect(render(unstagedRefusal('Continue Rebase', ['a', 'b', 'c']))).toBe(
      'Continue Rebase was not started: git needs every change staged, and these files have changes that are not: a, b, and c. Stage and Continue adds them to the commit; Stash and Continue sets them aside and puts them back afterwards. Nothing was changed.');
    // The count is the list's last item: one "and", never "…, and f3, and 2 more".
    const five = render(unstagedRefusal('Continue Rebase', ['f1', 'f2', 'f3', 'f4', 'f5']));
    expect(five).toContain('these files have changes that are not: f1, f2, f3, and 2 more. Stage');
    expect(five.split('. Stage')[0]?.match(/\band\b/g)?.length).toBe(2);
    expect(five).not.toContain('f4');
  });

  it('shows a hostile file name escaped: no link, no bidi override, no line break', () => {
    const shown = (paths) => shownText(render(unstagedRefusal('Continue Rebase', paths)));
    const link = shown(['x](command:foo)']);
    expect(link).not.toMatch(/\]\(/);
    expect(link).toContain('x] (command:foo)');
    const bidi = shown(['evil\u202etxt.exe', 'two\nlines.txt']);
    expect(bidi).not.toMatch(/[\u202e\n]/);
    expect(bidi).toContain('evil⟨U+202E⟩txt.exe');
    expect(bidi).toContain('two⟨U+000A⟩lines.txt');
  });
});

/** @covers REQ-CNF-001 */
describe('UT-CNF-001 — a conflict is one row, not two', () => {
  it('lists a conflicted file once', () => {
    // git reports both sides of an unmerged entry as `unmerged`, and the two-sided rule for
    // ordinary changes emitted every conflict twice — three conflicting files listed six
    // rows, where REQ-CNF-001's acceptance says exactly three. There is no staged side to
    // commit here: git refuses to commit at all while the entry is unmerged.
    const status = parseStatus([
      'u UU N... 100644 100644 100644 100644 a b c one.txt',
      'u AA N... 000000 100644 100644 100644 a b c two.txt',
      'u DU N... 100644 000000 100644 100644 a b c three.txt',
    ]);
    const rows = entriesFor('', status, { filterOwnPaths: (_repository, paths) => paths });
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.path)).toEqual(['one.txt', 'two.txt', 'three.txt']);
  });

  it('carries the conflict code onto the row', () => {
    const status = parseStatus(['u DU N... 100644 000000 100644 100644 a b c gone.txt']);
    const [row] = entriesFor('', status, { filterOwnPaths: (_repository, paths) => paths });
    expect(row.conflict).toBe('DU');
    expect(conflictLabel(row.conflict)).toBe('deleted by you');
  });

  it('still separates the two sides of an ordinary change', () => {
    // The control: the one-row rule must apply to conflicts only. `MM` is staged changes
    // plus further unstaged ones, and showing it once would hide half of what a commit
    // would include (REQ-CMT-021).
    const status = parseStatus(['1 MM N... 100644 100644 100644 aaa bbb both.txt']);
    const rows = entriesFor('', status, { filterOwnPaths: (_repository, paths) => paths });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.side)).toEqual(['staged', 'unstaged']);
  });
});

/** @covers REQ-CNF-005 */
describe('UT-CNF-005 — filtering to conflicted files', () => {
  it('keeps only the conflicted rows', () => {
    // The filter is a predicate over the same rows the tree is built from, applied before
    // the tree is built — the scope filter's rule, for the scope filter's reason: hiding
    // rows in a finished tree leaves empty directories standing.
    const status = parseStatus([
      'u UU N... 100644 100644 100644 100644 a b c conflicted.txt',
      '1 M. N... 100644 100644 100644 aaa bbb ordinary.txt',
    ]);
    const rows = entriesFor('', status, { filterOwnPaths: (_repository, paths) => paths });
    expect(rows.filter((row) => row.status === 'conflicted').map((row) => row.path))
      .toEqual(['conflicted.txt']);
    // The control: without the filter both rows are there.
    expect(rows.length).toBeGreaterThan(1);
  });
});

/**
 * @covers REQ-CNF-011
 *
 * The framings nothing had exercised. `framingFor` and `paneTitles` were the two least-covered
 * functions in the domain layer after the guard in `history/protocol.ts`, and what was missing
 * was every branch where the *context is incomplete* — no commit, no author, no subject. Those
 * are not edge cases: a rebase in progress has no commit to name until git says which one, and
 * a cherry-pick interrupted before its first pick has neither.
 *
 * They matter because REQ-A11Y-021 forbids building a sentence with a hole in it. Each of
 * these branches exists so that a missing argument selects a *different sentence* rather than
 * leaving an empty slot a translator cannot repair — in a language that puts the hash first,
 * the trailing space is not at the end.
 */
describe('UT-CNF-011 — the framing when the context is incomplete', () => {
  const full = { commit: 'abc1234', author: 'Ada', subject: 'topic', other: 'main' };
  const empty = { commit: null, author: null, subject: null, other: null };

  it('names the commit and author when both are known', () => {
    for (const operation of ['merge', 'revert']) {
      const text = render(framingFor({ ...full, operation }));
      expect(text, operation).toContain('abc1234');
      expect(text, operation).toContain('Ada');
    }
  });

  it('falls back to a whole sentence when they are not', () => {
    // Not "Conflicts during revert of commit  made by " — a different sentence.
    for (const operation of ['merge', 'revert', 'cherry-pick']) {
      const text = render(framingFor({ ...empty, operation }));
      expect(text, operation).not.toMatch(/ {2}|of commit\s*$|made by\s*$/);
      expect(text.length, operation).toBeGreaterThan(10);
    }
  });

  it('names the commit for a cherry-pick even with no author', () => {
    // Cherry-pick takes only the commit, so an author it never had must not select the
    // fallback and lose the one fact it does know.
    expect(render(framingFor({ ...full, author: null, operation: 'cherry-pick' })))
      .toContain('abc1234');
  });

  it('says something for a rebase, and for an operation it has never heard of', () => {
    expect(render(framingFor({ ...empty, operation: 'rebase' }))).toContain('rebase');
    // The `default` arm. A future git operation, or one this build does not model, still gets
    // a sentence rather than an empty pane.
    expect(render(framingFor({ ...empty, operation: 'something-new' })).length).toBeGreaterThan(10);
  });
});

/** @covers REQ-CNF-012 */
describe('UT-CNF-012 — the rebase pane titles, with each argument missing in turn', () => {
  const rebase = (subject, other) =>
    render(paneTitles({ operation: 'rebase', subject, other, source: null }).theirs);

  it('uses a different sentence for each combination rather than one with holes', () => {
    // Four branches, four sentences. This is REQ-A11Y-021 in one function: a `.trimEnd()` on
    // a sentence with a missing argument is a repair no translator can make.
    const both = rebase('topic', 'main');
    expect(both).toContain('topic');
    expect(both).toContain('main');

    expect(rebase('topic', null)).toContain('topic');
    expect(rebase('topic', null)).not.toContain('main');

    expect(rebase(null, 'main')).toContain('main');
    expect(rebase(null, 'main')).not.toContain('topic');

    const neither = rebase(null, null);
    expect(neither).toMatch(/^Rebasing$/);
  });

  it('leaves no doubled space or dangling preposition in any of them', () => {
    for (const [subject, other] of [['topic', 'main'], ['topic', null], [null, 'main'], [null, null]]) {
      const text = rebase(subject, other);
      expect(text, `${subject}/${other}`).not.toMatch(/ {2}| from$| $/);
    }
  });

  it('names both sides for a rebase, and nothing for an operation it has no wording for', () => {
    // A side left out keeps the view's own heading (REQ-CNF-010), so no pane is ever unnamed.
    const rebase = paneTitles({ operation: 'rebase', subject: null, other: null, source: null });
    expect(render(rebase.ours).length).toBeGreaterThan(0);
    expect(render(rebase.theirs).length).toBeGreaterThan(0);
    for (const operation of ['merge', 'cherry-pick', 'something-new']) {
      expect(paneTitles({ operation, subject: null, other: null, source: null }), operation).toEqual({});
    }
  });
});

/** @covers REQ-CNF-003 */
describe('UT-CNF-003 — the refs that keep copies carry their time, and go after 30 days', async () => {
  const { keptRef, keptToDrop, dropStdin, listKeptArgs, KEPT_MAX_AGE_MS, DROP_ARGS } = await import('../src/core/repository/kept-refs.ts');
  const now = 1_800_000_000_000;
  const day = 24 * 60 * 60 * 1000;

  it('names each kept ref by kind, time and id, and lists name, object and symref target', () => {
    expect(keptRef('backup', now, '3')).toBe('refs/gongjubao/backup/1800000000000-3');
    expect(keptRef('removed', now, 'abc123')).toBe('refs/gongjubao/removed/1800000000000-abc123');
    expect(listKeptArgs()).toEqual(['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', 'refs/gongjubao/backup/', 'refs/gongjubao/pruned/', 'refs/gongjubao/removed/', 'refs/gongjubao/undo/', 'refs/gongjubao/tag/', 'refs/gongjubao/branch/']);
    expect(KEPT_MAX_AGE_MS).toBe(30 * day);
    expect(DROP_ARGS).toEqual(['update-ref', '--no-deref', '--stdin']);
  });

  it('drops only the dated refs older than 30 days, never a symref, and counts the undated ones', () => {
    const oid = 'a'.repeat(40);
    const row = (ref, symref = '') => `${ref}\0${oid}\0${symref}`;
    const listed = [
      row(keptRef('backup', now - 31 * day, '1')),
      row(keptRef('pruned', now - 31 * day, 'deadbeef')),
      // An undone root commit's ref is swept the same way.
      row(keptRef('undo', now - 31 * day, 'cafe')),
      row(keptRef('backup', now - 29 * day, '2')),
      // A symref named like an old backup, pointing at a branch.
      row(keptRef('backup', now - 31 * day, '77'), 'refs/heads/precious'),
      row('refs/gongjubao/removed/0123456789abcdef0123456789abcdef01234567'),
      row('refs/gongjubao/other/1700000000000-1'),
    ].join('\n');
    expect(keptToDrop(listed, now)).toEqual({
      drop: [{ ref: keptRef('backup', now - 31 * day, '1'), oid }, { ref: keptRef('pruned', now - 31 * day, 'deadbeef'), oid }, { ref: keptRef('undo', now - 31 * day, 'cafe'), oid }],
      undated: ['refs/gongjubao/removed/0123456789abcdef0123456789abcdef01234567'],
      symrefs: [keptRef('backup', now - 31 * day, '77')],
    });
    // Each delete names the object it was listed with, so a ref moved since is not deleted.
    expect(dropStdin([{ ref: 'refs/a', oid }, { ref: 'refs/b', oid }])).toBe(`delete refs/a ${oid}\ndelete refs/b ${oid}\n`);
  });
});

/** @covers REQ-CNF-032 */
describe('UT-CNF-032 — the Resolve Conflicts row and its wording, from the state', () => {
  it('reads "Resolve Conflicts — N files" while any file is conflicted, in any operation', () => {
    const row = actionRow('merge', 3);
    expect(row?.kind).toBe('resolve');
    expect(render(row.label)).toBe('Resolve Conflicts — 3 files');
    expect(render(actionRow('rebase', 1).label)).toBe('Resolve Conflicts — 1 file');
    // An unstash conflict has no operation in progress, and still a conflict to resolve.
    expect(actionRow('none', 2)?.kind).toBe('resolve');
  });

  it('is absent with no conflict and no operation', () => {
    expect(actionRow('none', 0)).toBeNull();
  });
});

/** @covers REQ-CNF-033 */
describe('UT-CNF-033 — with no conflict left, the row is the operation\'s Continue', () => {
  it('words Continue for the operation the repository is in', () => {
    expect(actionRow('rebase', 0)).toEqual({ kind: 'continue', label: 'Continue Rebase' });
    expect(actionRow('merge', 0)).toEqual({ kind: 'continue', label: 'Continue Merge' });
    expect(actionRow('cherry-pick', 0)).toEqual({ kind: 'continue', label: 'Continue Cherry-Pick' });
    expect(actionRow('revert', 0)).toEqual({ kind: 'continue', label: 'Continue Revert' });
    // Bisect has no Continue (REQ-GIT-013), so no row.
    expect(actionRow('bisect', 0)).toBeNull();
  });

  it('continues each with what git finishes it by', () => {
    expect(continueArgs('rebase')).toEqual(['rebase', '--continue']);
    expect(continueArgs('cherry-pick')).toEqual(['cherry-pick', '--continue']);
    // The indicator offers no Continue for these two (REQ-GIT-013); Continue does.
    expect(continueArgs('merge')).toEqual(['merge', '--continue']);
    expect(continueArgs('revert')).toEqual(['revert', '--continue']);
    expect(continueArgs('bisect')).toBeNull();
    expect(continueArgs('none')).toBeNull();
  });

  it('names the rows of a stopped rebase that git asks a message for', () => {
    const done = 'pick 1111111 c1\npick 2222222 c2\n';
    const todo = 'reword 3333333 c3\nsquash 4444444 c4\nfixup -c 5555555 c5\nfixup 6666666 c6\nedit 7777777 c7\nexec make\n# reword 8888888 commented\n';
    expect(rowsNeedingEditor(done, todo)).toEqual(['reword 3333333 c3', 'squash 4444444 c4', 'fixup -c 5555555 c5']);
    // The row being carried out counts too: a stop on a squash's conflict commits its message next.
    expect(rowsNeedingEditor('pick 1111111 c1\ns 2222222 c2\n', '')).toEqual(['s 2222222 c2']);
    expect(rowsNeedingEditor('pick 1111111 c1\n', 'pick 2222222 c2\nedit 3333333 c3\n')).toEqual([]);
  });

  it('takes fixup -C and merge -C as they are, and asks for merge -c', () => {
    expect(rowsNeedingEditor('', 'fixup -C 1111111 c1\nmerge -C 2222222 label\nmerge -c 3333333 label\n')).toEqual(['merge -c 3333333 label']);
  });

  it('lets the held plan answer its own rows, not one added since', () => {
    const planned = 'pick 1111111 c1\nreword 2222222 c2\nsquash 3333333 c3\n';
    // git may write the hashes longer, and the verbs short.
    const todo = 'r 2222222aaaa c2\ns 3333333 c3\nreword 4444444 c4\n';
    expect(rowsNeedingEditor('pick 1111111 c1\n', todo, planned)).toEqual(['reword 4444444 c4']);
    // A row of the plan with another verb now is not the plan's.
    expect(rowsNeedingEditor('', 'reword 3333333 c3\n', planned)).toEqual(['reword 3333333 c3']);
  });

  it('runs every Continue with an editor that accepts the message git wrote', () => {
    // With no terminal git's editor fails ("Terminal is dumb"), or with TERM set waits in vi for ever.
    expect(CONTINUE_ENV).toEqual({ GIT_EDITOR: ':' });
  });
});

/** @covers REQ-CNF-034 */
describe('UT-CNF-034 — the Conflicts section at the top of Changes, and its rows\' actions', async () => {
  const { buildTree, filesIn } = await import('../src/core/changes/tree.ts');
  const { inlineActionsFor } = await import('../src/core/changes/rows.ts');
  const { keepSide, isDeletion } = await import('../src/core/conflicts/types.ts');
  const own = { filterOwnPaths: (_repository, paths) => paths };

  it('moves every conflicted file out of Unstaged into Conflicts, the first section, above Staged', () => {
    const status = parseStatus([
      'u UU N... 100644 100644 100644 100644 a b c one.txt',
      'u UD N... 100644 100644 000000 100644 a b c gone.txt',
      '1 M. N... 100644 100644 100644 aaa bbb staged.txt',
      '1 .M N... 100644 100644 100644 aaa aaa edited.txt',
    ]);
    const tree = buildTree(entriesFor('', status, own));
    expect(tree.map((node) => node.label)).toEqual(['Conflicts (2)', 'Staged (1)', 'Unstaged (1)']);
    expect(filesIn(tree[0]).map((node) => node.path)).toEqual(['gone.txt', 'one.txt']);
    expect(filesIn(tree[2]).map((node) => node.path)).toEqual(['edited.txt']);
  });

  it('has no Conflicts section while nothing is unmerged', () => {
    const tree = buildTree(entriesFor('', parseStatus(['1 .M N... 100644 100644 100644 aaa aaa edited.txt']), own));
    expect(tree.map((node) => node.section)).toEqual(['unstaged']);
  });

  it('offers Open in Merge View, Accept Yours and Accept Theirs on a content conflict, Keep Modified and Keep Deleted on a deletion', () => {
    expect(inlineActionsFor('file.conflicted')).toEqual([
      { command: 'gongjubao.showLocalVersion', icon: 'go-to-file' },
      { command: 'gongjubao.openMergeEditor', icon: 'git-merge' },
      { command: 'gongjubao.acceptYours', icon: 'all-left' },
      { command: 'gongjubao.acceptTheirs', icon: 'all-right' },
    ]);
    expect(inlineActionsFor('file.conflicted.deletion')).toEqual([
      { command: 'gongjubao.keepModified', icon: 'keep' },
      { command: 'gongjubao.keepDeleted', icon: 'trash' },
    ]);
  });

  it('points the Accept icons at their side\'s column: with theirs on the left (merge.incomingSide) they swap', () => {
    expect(inlineActionsFor('file.conflicted', 'left').map((action) => action.icon)).toEqual(['go-to-file', 'git-merge', 'all-right', 'all-left']);
  });

  it('keeps the modified side or the deletion as git\'s side for each kind, and nothing where there is no deleted side', () => {
    expect([keepSide('modified', 'deleted-by-you'), keepSide('deleted', 'deleted-by-you')]).toEqual(['theirs', 'yours']);
    expect([keepSide('modified', 'deleted-by-them'), keepSide('deleted', 'deleted-by-them')]).toEqual(['yours', 'theirs']);
    expect([keepSide('modified', 'both-deleted'), keepSide('deleted', 'both-deleted')]).toEqual([null, 'yours']);
    expect([keepSide('modified', 'both-modified'), keepSide('deleted', 'both-added')]).toEqual([null, null]);
    expect(['deleted-by-you', 'deleted-by-them', 'both-deleted', 'both-modified', 'both-added'].map(isDeletion)).toEqual([true, true, true, false, false]);
  });
});

/** @covers REQ-CNF-035 */
describe('UT-CNF-035 — the operation header says what is in progress, how far, in REQ-CNF-030\'s words', async () => {
  const { operationHeader, sideNames, counter } = await import('../src/core/conflicts/header.ts');
  const base = { branch: 'main', other: null, commit: null, subject: null, head: 'f552a7f0', progress: null, rewrite: null };
  const shown = (info) => {
    const header = operationHeader({ ...base, ...info });
    return [render(header.label), header.description === null ? null : render(header.description)];
  };

  it('names the commit and subject of a cherry-pick and a revert, the two branches of a merge, and a rebase\'s step', () => {
    expect(shown({ operation: 'cherry-pick', commit: '9f379f30', subject: 'Parser: read the header first' }))
      .toEqual(['Cherry-picking 9f379f30 · Parser: read the header first', null]);
    expect(shown({ operation: 'revert', commit: '9f379f30', subject: 'Parser' })).toEqual(['Reverting 9f379f30 · Parser', null]);
    expect(shown({ operation: 'merge', other: 'feature' })).toEqual(['Merging feature into main', null]);
    expect(shown({ operation: 'rebase', other: 'origin/main', progress: { done: 2, total: 5 } })).toEqual(['Rebasing main onto origin/main', '2 of 5']);
  });

  it('says less, never a hole, when git keeps less', () => {
    expect(shown({ operation: 'cherry-pick' })).toEqual(['Cherry-picking', null]);
    expect(shown({ operation: 'merge', branch: null, other: 'feature' })).toEqual(['Merging feature', null]);
    expect(shown({ operation: 'rebase', branch: null })).toEqual(['Rebasing', null]);
  });

  it('says a Modify or a Drop rather than a rebase, and where its replay stopped, its own edit step left out of the count', () => {
    const modify = { kind: 'modify', commit: 'd7184cd0', subject: 'Parser: read the header first', later: 2 };
    expect(shown({ operation: 'rebase', rewrite: modify, commit: 'd7184cd0', progress: { done: 1, total: 3 } }))
      .toEqual(['Modifying d7184cd0 · Parser: read the header first', '2 later commits will be replayed onto it']);
    expect(shown({ operation: 'rebase', rewrite: modify, commit: '93574970', subject: 'Spell out line three', progress: { done: 2, total: 3 } }))
      .toEqual(['Modifying d7184cd0 · Parser: read the header first', 'Replay stopped at 93574970 (1 of 2): Spell out line three']);
    expect(shown({ operation: 'rebase', rewrite: { ...modify, later: 0 }, progress: { done: 1, total: 1 } })[1]).toBe('No later commits to replay.');
    expect(shown({ operation: 'rebase', rewrite: { ...modify, kind: 'drop', later: 2 }, commit: '93574970', subject: 'Spell out', progress: { done: 1, total: 2 } }))
      .toEqual(['Dropping d7184cd0 · Parser: read the header first', 'Replay stopped at 93574970 (1 of 2): Spell out']);
  });

  it('names what Accept Yours and Accept Theirs take, with the rebase inversion (REQ-CNF-004)', () => {
    expect(sideNames({ ...base, operation: 'merge', other: 'feature', commit: '0123abcd' })).toEqual({ yours: 'main · f552a7f0', theirs: 'feature · 0123abcd' });
    expect(sideNames({ ...base, operation: 'rebase', branch: 'feature', other: 'main', commit: '0123abcd' })).toEqual({ yours: 'main · f552a7f0', theirs: 'feature · 0123abcd' });
    // A Modify's or Drop's replay names the rewritten branch, not a bare hash.
    expect(sideNames({ ...base, operation: 'rebase', branch: 'work', other: '60908750', commit: '0123abcd', rewrite: { kind: 'modify', commit: 'b1', subject: 'B', later: 1 } })).toEqual({ yours: 'work (rewritten) · f552a7f0', theirs: 'work · 0123abcd' });
    expect(sideNames({ ...base, operation: 'cherry-pick', commit: '0123abcd', subject: 'Fix' })).toEqual({ yours: 'main · f552a7f0', theirs: '0123abcd · Fix' });
  });

  it('draws the header\'s glyph by what is in progress, Abort as a word, and a conflict row\'s name before its type', async () => {
    const { operationIcon, inlineActionsFor } = await import('../src/core/changes/rows.ts');
    const { readFileSync } = await import('node:fs');
    expect([operationIcon('modify'), operationIcon('drop'), operationIcon(undefined)]).toEqual(['edit', 'trash', 'git-merge']);
    const icons = readFileSync(new URL('../src/webview/icons.ts', import.meta.url), 'utf8');
    expect(icons).toMatch(/^\s+edit: '/m);
    expect(inlineActionsFor('operation').map((action) => action.command)).toEqual(['gongjubao.abortOperation']);
    const page = readFileSync(new URL('../src/views/changes-page.ts', import.meta.url), 'utf8');
    expect(page).toMatch(/'gongjubao\.abortOperation' \? \{ text: vscode\.l10n\.t\('Abort'\) \}/);
    const css = readFileSync(new URL('../src/webview/changes.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.action\.text \{[^}]*--vscode-button-secondaryBackground/);
    expect(css).toMatch(/\.action\.text \{[^}]*border: 1px solid var\(--vscode-button-secondaryBorder, transparent\)/);
    expect(css).toMatch(/\.row\[data-vscode-context\*='"viewItem":"file\.conflicted'\] \.label \{\s*flex: 0 1 auto;/);
  });

  it('reads only a positive whole number as git\'s step counter', () => {
    expect(['3', ' 3\n', '0', '-1', 'x', '', null].map(counter)).toEqual([3, 3, null, null, null, null, null]);
  });
});

/** @covers REQ-CNF-036 */
describe('UT-CNF-036 — staging a conflicted file that still has conflict markers asks first', async () => {
  const { markersLeftQuestion } = await import('../src/core/conflicts/framing.ts');
  it('names the file and its count, or the files, and asks whether to stage anyway', () => {
    expect(render(markersLeftQuestion([{ path: 'README.md', count: 2 }]))).toBe('README.md still has 2 conflicts. Stage it anyway?');
    expect(render(markersLeftQuestion([{ path: 'a.txt', count: 1 }]))).toBe('a.txt still has 1 conflict. Stage it anyway?');
    expect(render(markersLeftQuestion([{ path: 'a.txt', count: 1 }, { path: 'b.txt', count: 3 }])))
      .toBe('2 files still have conflicts: a.txt and b.txt. Stage them anyway?');
    expect(render(markersLeftQuestion([{ path: 'x\ny', count: 1 }]))).toContain('⟨U+000A⟩');
  });

  it('says the same in two parts over the page', async () => {
    const { markersLeftParts } = await import('../src/core/conflicts/framing.ts');
    for (const files of [[{ path: 'a.txt', count: 1 }], [{ path: 'README.md', count: 2 }], [{ path: 'a.txt', count: 1 }, { path: 'x\ny', count: 3 }]]) {
      const { title, text } = markersLeftParts(files);
      expect(`${render(text)} ${render(title)}`).toBe(render(markersLeftQuestion(files)));
    }
  });
});
