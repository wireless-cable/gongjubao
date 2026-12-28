import { describe, it, expect } from 'vitest';
import {
  stashListArgs, parseStashList, refOfStash, stashPushArgs, stashApplyArgs, stashBranchArgs, stashDropArgs, stashClearArgs, stashDiffArgs, silentMessage, dropConfirmation, dropDetail, DROP_BUTTON, keptAfterConflict, CLEAR_TITLE, clearDetail, CLEAR_BUTTON, UNSTASH_TITLE, unstashTitleFor,
  trackedStatusArgs, keptInTheWay,
} from '../src/core/stash/stash.ts';
import {
  createPatchArgs, affectedFiles, includeArgs, patchFiles, patchReads, stripCandidates, applyArgs, PATCH_SOURCE_OPTIONS, rollbackArgs, planFrom,
  failureReport, PARTIAL_FAILURE, OFFER_ROLLBACK, ROLLBACK, commitPatchArgs, patchFileName } from '../src/core/patch/apply.ts';
import { commitDiffRevisions } from '../src/core/log/files.ts';
import { HISTORY_MENU, historyMenuInvocation, isFromHistory } from '../src/core/history/protocol.ts';
import { COMMIT_MENU } from '../src/core/log/commit-menu.ts';
import { invocationFor } from '../src/core/log/menu.ts';

const EMPTY = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
import { render } from './render.mjs';
import { STASH_ACTIONS } from '../tests/integration/support/spec-tables.ts';
import { readFileSync } from 'node:fs';
import { settingProperties } from './manifest.mjs';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const NUL = '\u0000';

/** @covers REQ-SHV-003 */
describe('UT-SHV-003 — the stash list carries message, branch and date', () => {
  /** One record as `git stash list -z --format=%gd%x00%H%x00%aI%x00%B` writes it. */
  const SHA = 'a'.repeat(40);
  const record = (ref, date, subject, sha = SHA) => [ref, sha, date, subject].join(NUL) + NUL;

  it('parses the real format git emits', () => {
    expect(parseStashList(record('stash@{0}', '2026-09-04T16:21:20+02:00', 'On main: my work')))
      .toEqual([{
        ref: 'stash@{0}', sha: SHA, branch: 'main', message: 'my work', date: '2026-09-04T16:21:20+02:00',
      }]);
  });

  it('finds a stash by its commit wherever it has moved to', () => {
    const list = parseStashList(record('stash@{0}', '2026-01-02T00:00:00Z', 'On main: made later', 'b'.repeat(40))
      + record('stash@{1}', '2026-01-01T00:00:00Z', 'On main: the one picked'));
    expect(refOfStash(list, SHA)).toBe('stash@{1}');
    expect(refOfStash(list, 'c'.repeat(40))).toBeNull();
  });

  it('asks for NUL-separated records and the full message body', () => {
    // `-z` because a newline separator works until a field contains one — the same defect
    // WP-4.1's ref snapshot had. `%B` rather than `%gs` because, measured, `%gs` collapses a
    // multi-line stash message to one line and `%B` keeps it.
    expect(stashListArgs()).toEqual(['stash', 'list', '-z', '--format=%gd%x00%H%x00%aI%x00%B']);
  });

  it('keeps a multi-line message whole', () => {
    // The reason for both choices above, in one assertion.
    const long = `first${'\n'.repeat(200_000)}second`;
    expect(parseStashList(record('stash@{0}', '2026-01-01T00:00:00Z', `On main: ${long}\n\n`))[0].message === long).toBe(true);
    const entries = parseStashList(record('stash@{0}', '2026-01-01T00:00:00Z', 'On main: first\nsecond'));
    expect(entries).toHaveLength(1);
    expect(entries[0].message).toBe('first\nsecond');
  });

  it('keeps a message that holds the old separator and a copy of a record, and drops a record that was cut short', () => {
    const odd = `On main: a\u001f${'b'.repeat(40)}\u001fc\nstash@{1}`;
    const listed = record('stash@{0}', '2026-01-01T00:00:00Z', odd) + record('stash@{1}', '2026-01-02T00:00:00Z', 'On main: next');
    expect(parseStashList(listed).map((entry) => entry.message)).toEqual([odd.slice('On main: '.length), 'next']);
    expect(parseStashList(listed.slice(0, -20)).map((entry) => entry.ref)).toEqual(['stash@{0}']);
  });

  it('reads several records without the later ones drifting', () => {
    const two = record('stash@{0}', '2026-01-01T00:00:00Z', 'On main: one\nstill one')
      + record('stash@{1}', '2026-01-02T00:00:00Z', 'On other: two');
    const entries = parseStashList(two);
    expect(entries.map((entry) => entry.ref)).toEqual(['stash@{0}', 'stash@{1}']);
    expect(entries[1].branch).toBe('other');
    expect(entries[1].message).toBe('two');
  });

  it('reports a detached-HEAD stash as having no branch', () => {
    // git writes `On (no branch): …`, which is a state, not a branch called `(no branch)`.
    const entries = parseStashList(record('stash@{0}', '2026-01-01T00:00:00Z', 'On (no branch): work'));
    expect(entries[0].branch).toBeNull();
    expect(entries[0].message).toBe('work');
  });

  it('splits only at git\'s own prefix', () => {
    const entries = parseStashList(record('stash@{0}', '2026-01-01T00:00:00Z', 'On main: fix: the thing'));
    expect(entries[0].message).toBe('fix: the thing');
  });

  it('offers the reference implementation\'s verified operations', () => {
    expect([...STASH_ACTIONS]).toEqual(['Pop', 'Apply', 'Unstash…', 'Drop', 'Clear']);
    expect(UNSTASH_TITLE).toBe('Unstash Changes');
    expect(render(unstashTitleFor('repo'))).toBe('Unstash Changes in repo');
  });
});

/** @covers REQ-SHV-001 */
describe('UT-SHV-001 — creating a stash', () => {
  it('keeps the index when asked, which is a push option', () => {
    // Measured: after `git stash push --keep-index`, `git status` reported `M  f.txt`.
    expect(stashPushArgs({ keepIndex: true, message: 'm' }))
      .toEqual(['stash', 'push', '--keep-index', '-m', 'm']);
  });

  it('omits the message flag entirely when there is no message', () => {
    // `-m ''` is not the same as no `-m`: git records an empty message rather than its own.
    expect(stashPushArgs({})).toEqual(['stash', 'push']);
    expect(stashPushArgs({ message: '' })).toEqual(['stash', 'push']);
  });

  it('puts the message last, after the flag that expects it', () => {
    // So a message beginning with `-` sits where git reads a value, not another option.
    const args = stashPushArgs({ message: '--not-a-flag' });
    expect(args[args.length - 2]).toBe('-m');
    expect(args[args.length - 1]).toBe('--not-a-flag');
  });
});

/** @covers REQ-SHV-002 */
describe('UT-SHV-002 — stashing without being asked anything', () => {
  it('generates a message naming the branch and the time', () => {
    expect(silentMessage('main', new Date('2026-09-04T16:21:00Z'))).toBe('main: stashed at 2026-09-04 16:21');
    expect(silentMessage(null, new Date('2026-09-04T16:21:00Z'))).toBe('Stashed at 2026-09-04 16:21');
  });
});

/** @covers REQ-SHV-004 */
describe('UT-SHV-004 — every unstash control maps to real git behaviour', () => {
  it('distinguishes --index from --keep-index', () => {
    // The two sound like one idea and are not: `--keep-index` is a `push` option about what
    // stays behind, `--index` is an `apply`/`pop` option about what comes back. Measured:
    // `git stash apply --index` restored both sides, reported as `MM`.
    expect(stashApplyArgs('stash@{0}', { reinstateIndex: true }))
      .toEqual(['stash', 'apply', '--index', '--end-of-options', 'stash@{0}']);
    expect(stashPushArgs({ keepIndex: true })).toContain('--keep-index');
    expect(stashApplyArgs('stash@{0}', {})).not.toContain('--keep-index');
  });

  it('pops when Pop stash is chosen', () => {
    expect(stashApplyArgs('stash@{0}', { pop: true })[1]).toBe('pop');
    expect(stashApplyArgs('stash@{0}', {})[1]).toBe('apply');
  });

  it('creates a branch from the stash', () => {
    expect(stashBranchArgs('feature', 'stash@{0}'))
      .toEqual(['stash', 'branch', '--end-of-options', 'feature', 'stash@{0}']);
  });

  it('builds drop and clear', () => {
    expect(stashDropArgs('stash@{1}')).toEqual(['stash', 'drop', '--end-of-options', 'stash@{1}']);
    expect(stashClearArgs()).toEqual(['stash', 'clear']);
  });
});

/** @covers REQ-SHV-005 */
describe('UT-SHV-005 — destructive stash operations name what they destroy', () => {
  it('names the stash and its message when dropping one', () => {
    // Drop, as the action is labelled, in the §9.2 confirmation shape.
    expect(render(dropConfirmation('stash@{0}'))).toBe('Drop Stash stash@{0}?');
    expect(render(dropDetail('my work'))).toBe('"my work". Its changes are kept nowhere else.');
    expect(render(DROP_BUTTON)).toBe('Drop Stash');
  });

  it('says clearing cannot be undone', () => {
    // Drop's shape, and messages, so a translation reaches the modal.
    expect(render(CLEAR_TITLE)).toBe('Clear All Stashes?');
    expect(render(clearDetail(1))).toBe('1 stash. This cannot be undone.');
    expect(render(clearDetail(3))).toBe('3 stashes. This cannot be undone.');
    expect(render(CLEAR_BUTTON)).toBe('Clear All Stashes');
  });
});

/** @covers REQ-SHV-006 */
describe('UT-SHV-006 — a conflicting pop keeps the stash, and says so', () => {
  it('tells the user the stash survived', () => {
    // Measured: a conflicting `git stash pop` exits 1 and leaves the entry in
    // `git stash list`. git already does the right thing; the requirement is about not
    // dropping it ourselves and about saying so, because a failed pop looks exactly like a
    // lost stash from the outside.
    const message = render(keptAfterConflict('stash@{0}'));
    expect(message).toContain('kept');
    expect(message).toContain('stash@{0}');
  });

  it('has no argument list that drops after a pop', () => {
    // The control on the rule: `pop` is one command, and nothing here appends a `drop`.
    expect(stashApplyArgs('stash@{0}', { pop: true })).not.toContain('drop');
  });

  it('an untracked file in the way says the tracked changes came back only when the tracked status moved', () => {
    // Measured: with an untracked file of the entry in the
    // way, `stash pop --index` on git 2.25-2.29 stops before applying anything tracked, on 2.44 and later it applies
    // them first; 2.29 and 2.44 both exit 1. So only the tracked status, read before and after, separates them.
    expect(trackedStatusArgs()).toEqual(['status', '--porcelain', '-z', '--untracked-files=no']);
    const back = 'M  a.txt\0 M c.txt\0';
    expect(keptInTheWay('', back, 'untracked')).toBe('untracked');
    expect(keptInTheWay('', back, 'both')).toBe('both');
    // git 2.25-2.29: nothing tracked moved, so no "Restored" and no Drop Stash (the entry is the only copy).
    expect(keptInTheWay('', '', 'untracked')).toBe('nothing');
    expect(keptInTheWay(back, back, 'both')).toBe('nothing');
    // A status that could not be read is the safe answer, never "restored".
    expect(keptInTheWay(null, back, 'untracked')).toBe('nothing');
    expect(keptInTheWay('', null, 'untracked')).toBe('nothing');
  });

  it('B3: an unmerged entry after the pop is a conflict, never kept as restored', () => {
    // Measured on 2.44 and 2.56 (pop.sh case f): a tracked conflict and an untracked file in the way, `UU a.txt`.
    expect(keptInTheWay('', 'UU a.txt\0M  c.txt\0', 'untracked')).toBeUndefined();
    expect(keptInTheWay('', 'M  c.txt\0AA b.txt\0', 'both')).toBeUndefined();
    // A rename's old path is its own field, and a name that reads like a code is not one.
    expect(keptInTheWay('', 'R  new.txt\0UU old.txt\0', 'untracked')).toBe('untracked');
  });
});

/** @covers REQ-SHV-007 */
describe('UT-SHV-007 — what a stash is compared against', () => {
  it('offers both comparisons as menu entries, with no stash.diffBase setting to choose one', () => {
    expect(settingProperties(manifest)['gongjubao.stash.diffBase']).toBeUndefined();
  });

  it('compares against the parent commit or the working tree', () => {
    expect(stashDiffArgs('stash@{0}', 'parent'))
      .toEqual(['diff', '--end-of-options', 'stash@{0}^', 'stash@{0}']);
    expect(stashDiffArgs('stash@{0}', 'local'))
      .toEqual(['diff', '--end-of-options', 'stash@{0}']);
  });
});

const PATCH = [
  'diff --git a/p1.txt b/p1.txt',
  'index a29bdeb..f0262a2 100644',
  '--- a/p1.txt',
  '+++ b/p1.txt',
  '@@ -1 +1 @@',
  '-line1',
  '+CHANGED1',
  'diff --git a/sub/p2.txt b/sub/p2.txt',
  'index a29bdeb..f0262a2 100644',
  '--- a/sub/p2.txt',
  '+++ b/sub/p2.txt',
  '@@ -1 +1 @@',
  '-line2',
  '+CHANGED2',
  '',
].join('\n');

/** @covers REQ-SHV-020 */
describe('UT-SHV-020 — creating a patch', () => {
  // Save Patch… on a commit.
  it('saves a commit as format-patch, so git am keeps author and message; a file\'s History scopes it', () => {
    expect(commitPatchArgs({ left: 'p0', right: 'abc1234' }, null, false)).toEqual(['format-patch', '-1', '--stdout', '--binary', '--end-of-options', 'abc1234']);
    expect(commitPatchArgs({ left: 'p0', right: 'abc1234' }, 'src/a.ts', false)).toEqual(['format-patch', '-1', '--stdout', '--binary', '--end-of-options', 'abc1234', '--', 'src/a.ts']);
    // Reverse stays a plain diff, applied with git apply.
    expect(commitPatchArgs({ left: 'p0', right: 'abc1234' }, 'src/a.ts', true)).toEqual(['diff', ...PATCH_SOURCE_OPTIONS, '--binary', '-R', '--end-of-options', 'p0', 'abc1234', '--', 'src/a.ts']);
  });

  it('diffs a root commit against the empty tree, as Show Commit does, never `<root>^` (rootsweep)', () => {
    const root = commitDiffRevisions('abc1234', [], 'sha1');
    expect(commitPatchArgs(root, null, true)).toEqual(['diff', ...PATCH_SOURCE_OPTIONS, '--binary', '-R', '--end-of-options', EMPTY, 'abc1234']);
    expect(createPatchArgs({ commit: root, paths: [], reverse: false, staged: false })).toEqual(['diff', ...PATCH_SOURCE_OPTIONS, '--binary', '--end-of-options', EMPTY, 'abc1234', '--']);
  });

  it('names the file <short hash>-<subject slug>.patch', () => {
    expect(patchFileName('0123456789abcdef', 'Fix: the Log\'s "busy" state (#50)')).toBe('01234567-fix-the-log-s-busy-state-50.patch');
    expect(patchFileName('0123456789abcdef', '')).toBe('01234567.patch');
    expect(patchFileName('0123456789abcdef', 'Ünïcode — dash')).toBe('01234567-unicode-dash.patch');
    expect(patchFileName('0123456789abcdef', 'x'.repeat(80)).length).toBe('01234567-'.length + 50 + '.patch'.length);
  });

  it('restricts to the selected files', () => {
    const args = createPatchArgs({ commit: null, paths: ['a.txt', 'b.txt'], reverse: false, staged: false });
    expect(args).toEqual(['diff', ...PATCH_SOURCE_OPTIONS, '--binary', '--end-of-options', '--', 'a.txt', 'b.txt']);
  });

  it('takes a commit against its parent', () => {
    expect(createPatchArgs({ commit: { left: 'p0', right: 'abc1234' }, paths: [], reverse: false, staged: false }))
      .toEqual(['diff', ...PATCH_SOURCE_OPTIONS, '--binary', '--end-of-options', 'p0', 'abc1234', '--']);
  });

  it('reverses when asked', () => {
    expect(createPatchArgs({ commit: null, paths: [], reverse: true, staged: false })).toContain('-R');
    expect(createPatchArgs({ commit: null, paths: [], reverse: false, staged: false })).not.toContain('-R');
  });

  it('always includes binary files', () => {
    // A patch that silently omits a binary file is a patch that applies cleanly and loses
    // work.
    expect(createPatchArgs({ commit: null, paths: [], reverse: false, staged: false })).toContain('--binary');
  });

  it('lists the files a patch touches, from the patch itself', () => {
    expect(affectedFiles(PATCH)).toEqual(['p1.txt', 'sub/p2.txt']);
  });
});

/** @covers REQ-SHV-023 */
describe('UT-SHV-023 — Copy Diff and Save Patch… on a commit, for this file or the whole commit', () => {
  const hash = 'c'.repeat(40);
  const file = 'file:///w/src/app.ts';
  const item = (title) => HISTORY_MENU.find((entry) => entry.title === title);
  const run = (title) => historyMenuInvocation(item(title).id, hash, 'src/app.ts', file, item(title).whole === true);

  it('offers both actions twice in History, the file\'s first, after Copy Revision Number', () => {
    expect(HISTORY_MENU.slice(0, 5).map((entry) => entry.title)).toEqual([
      'Copy Revision Number', 'Copy Diff for This File', 'Copy Diff for Whole Commit',
      'Save Patch for This File…', 'Save Patch for Whole Commit…',
    ]);
  });

  it('gives the file\'s items the file, and the whole commit\'s the file only to find the repository', () => {
    expect(run('Copy Diff for This File')).toEqual({ command: 'gongjubao.copyCommitPatch', args: [hash, file] });
    expect(run('Copy Diff for Whole Commit')).toEqual({ command: 'gongjubao.copyCommitPatch', args: [hash, file, true] });
    expect(run('Save Patch for This File…')).toEqual({ command: 'gongjubao.saveCommitPatch', args: [hash, file] });
    expect(run('Save Patch for Whole Commit…')).toEqual({ command: 'gongjubao.saveCommitPatch', args: [hash, file, true] });
    // A page restored from an older build posts no `whole`: that is the file's item, as Save Patch… was.
    expect(historyMenuInvocation('gongjubao.saveCommitPatch', hash, 'src/app.ts', file)).toEqual({ command: 'gongjubao.saveCommitPatch', args: [hash, file] });
  });

  it('accepts `whole` from the page only as a boolean', () => {
    expect(isFromHistory({ kind: 'command', command: 'gongjubao.copyCommitPatch', hash: 'abc1234', whole: true })).toBe(true);
    expect(isFromHistory({ kind: 'command', command: 'gongjubao.copyCommitPatch', hash: 'abc1234' })).toBe(true);
    expect(isFromHistory({ kind: 'command', command: 'gongjubao.copyCommitPatch', hash: 'abc1234', whole: 'yes' })).toBe(false);
    // Only a row the menu offers: Copy Revision Number has no whole-commit twin.
    expect(isFromHistory({ kind: 'command', command: 'gongjubao.copyRevisionNumber', hash: 'abc1234', whole: true })).toBe(false);
  });

  it('offers plain Copy Diff and Save Patch… in the Log, on one commit, for the whole commit', () => {
    const inspect = COMMIT_MENU.filter((entry) => entry.group === 'Inspect').map((entry) => entry.title);
    expect(inspect.slice(0, 3)).toEqual(['Copy Revision Number', 'Copy Diff', 'Save Patch…']);
    for (const id of ['gongjubao.copyCommitPatch', 'gongjubao.saveCommitPatch']) {
      expect(COMMIT_MENU.find((entry) => entry.id === id).selection).toBe('one');
      // No file argument: the command saves or copies the whole commit.
      expect(invocationFor({ command: id, hash }, [hash, 'd'.repeat(40)])).toEqual({ command: id, args: [hash, undefined] });
    }
  });
});

/** @covers REQ-SHV-021 */
describe('UT-SHV-021 — applying a patch, including one with an extra directory', () => {
  it('tries -p1 first, then deeper', () => {
    // Measured: a patch whose paths all gained one directory fails `git apply --check`
    // outright and succeeds with `-p2`. -p1 is tried first because that is what a
    // git-generated patch wants.
    const candidates = stripCandidates(['p1.txt', 'sub/p2.txt']);
    expect(candidates[0]).toBe(1);
    expect(candidates).toContain(2);
  });

  it('asks git for the files, with the options of the apply and the level it uses', () => {
    expect(patchReads(2)).toEqual({
      now: ['apply', '-p2', '--numstat', '-z'], before: ['apply', '-R', '-p2', '--numstat', '-z'], summary: ['apply', '-p2', '--summary'],
    });
  });

  it('names each file as git does: made, deleted, renamed, copied, another mode, or a change of the content', () => {
    // As git 2.56 prints them; the reversed read has the old names, last file first.
    const now = '1\t0\tnew file.txt\0' + '0\t1\tgone.txt\0' + '1\t1\tto\tb.txt\0' + '0\t0\tcopy.txt\0' + '0\t0\trun.sh\0-\t-\tpic.png\0' + '2\t0\tlink\0';
    const before = '0\t2\tlink\0-\t-\tpic.png\0' + '0\t0\trun.sh\0' + '0\t0\trun.sh\0' + '1\t1\tfrom.txt\0' + '1\t0\tgone.txt\0' + '0\t1\tnew file.txt\0';
    const summary = ' create mode 100644 new file.txt\n delete mode 100644 gone.txt\n rename from.txt => to\tb.txt (90%)\n copy run.sh => copy.txt (100%)\n mode change 100644 => 100755 run.sh\n create mode 120000 link\n';
    expect(patchFiles(now, before, summary).map((file) => [file.path, file.from, file.what && render(file.what)])).toEqual([
      ['new file.txt', 'new file.txt', 'new file'], ['gone.txt', 'gone.txt', 'deleted'], ['to\tb.txt', 'from.txt', 'renamed from from.txt'],
      ['copy.txt', 'run.sh', 'copied from run.sh'], ['run.sh', 'run.sh', 'mode 100644 => 100755'], ['pic.png', 'pic.png', null], ['link', 'link', 'new symbolic link'],
    ]);
    // The two reads do not fit together: no list, so nothing is applied on it.
    expect(patchFiles('1\t0\ta\0', '', '')).toEqual([]);
  });

  it('pairs the old names in each order of the reversed read, and takes no line from inside a name', () => {
    // The output of git 2.56.1, and of 2.25.5, whose reversed read has the files in the order of the patch.
    const odd = 'x\n delete mode 100644 b';
    const names = (list) => list.map((name) => `1\t1\t${name}\0`).join('');
    const now = names(['a2', 'b', 'd/c2', 'g', 'l', 'nl', 'sm', odd, 'plain']);
    const before = ['a', 'b', 'd/c', 'g', 'l', 'nl', 'sm', odd, 'plain'];
    const summary = ' rename a => a2 (96%)\n rename d/{c => c2} (100%)\n mode change 100644 => 100755\n delete mode 100644 g\n create mode 120000 l\n'
      + ` mode change 100644 => 100755 nl\n create mode 160000 sm\n create mode 100644 ${odd}\n create plain\n`;
    for (const order of [before, [...before].reverse()]) {
      expect(patchFiles(now, names(order), summary).map((file) => [file.path, file.from, file.what && render(file.what)])).toEqual([
        ['a2', 'a', 'renamed from a'], ['b', 'b', null], ['d/c2', 'd/c', 'renamed from d/c, mode 100644 => 100755'], ['g', 'g', 'deleted'],
        ['l', 'l', 'new symbolic link'], ['nl', 'nl', 'mode 100644 => 100755'], ['sm', 'sm', 'new submodule'], [odd, odd, 'new file'], ['plain', 'plain', 'new file'],
      ]);
    }
    // `foo b` has no line of its own: the line of the other file ends with the same words.
    expect(patchFiles(names(['b', 'foo b']), names(['b', 'foo b']), ' create mode 100755 foo b\n').map((file) => file.what && render(file.what)))
      .toEqual([null, 'new file, executable']);
    // A line that belongs to no file: no list.
    expect(patchFiles(names(['b']), names(['b']), ' delete mode 100644 c\n')).toEqual([]);
  });

  it('gives --include each name as itself, not as a pattern', () => {
    expect(includeArgs(['[a].txt', 'b*?\\.txt', 'c.txt'])).toEqual(['--include', '\\[a].txt', '--include', 'b\\*\\?\\\\.txt', '--include', 'c.txt']);
  });

  it('omits -p1, which is git\'s default', () => {
    expect(applyArgs(1, {})).toEqual(['apply']);
    expect(applyArgs(2, {})).toEqual(['apply', '-p2']);
  });

  it('checks without writing anything', () => {
    expect(applyArgs(1, { check: true })).toEqual(['apply', '--check']);
  });

  it('rolls back by reversing the same patch', () => {
    // Exact, where reconstructing the previous contents from the working tree would guess at
    // anything the user changed in between.
    expect(rollbackArgs(2)).toEqual(['apply', '-R', '-p2']);
  });
});

/** @covers REQ-SHV-022 */
describe('UT-SHV-022 — a partial apply is reported, never hidden', () => {
  it('separates what would apply from what would not', () => {
    const plan = planFrom(new Map([['ok.txt', true], ['bad.txt', false], ['fine.txt', true]]));
    expect(plan.appliable).toEqual(['ok.txt', 'fine.txt']);
    expect(plan.failing).toEqual(['bad.txt']);
  });

  it('names the failures, using the reference implementation\'s wording', () => {
    const plan = planFrom(new Map([['bad.txt', false]]));
    expect(failureReport(plan)).toContain(PARTIAL_FAILURE);
    expect(failureReport(plan)).toContain('bad.txt');
    expect(OFFER_ROLLBACK).toContain('would you like to rollback them?');
    expect(ROLLBACK).toBe('Rollback');
  });

  it('reports nothing failing when nothing failed', () => {
    // The control: a plan builder that always reported failures would pass the test above.
    expect(planFrom(new Map([['ok.txt', true]])).failing).toEqual([]);
  });
});
