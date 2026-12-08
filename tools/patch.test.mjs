/**
 * Partial commit — UT-CMT-030, UT-CMT-031, and REQ-TST-013's round-trip shape.
 *
 * @covers REQ-CMT-030, REQ-CMT-031
 *
 * The fixtures are real `git diff` output. The projection rules are the kind of thing a
 * hand-written fixture gets wrong quietly: the first version of the parser treated the
 * trailing '' from splitting git's output as a context line, which inflated a hunk's
 * counts and produced a patch git refused — and only a real round-trip found it.
 */

import { describe, it, expect } from 'vitest';
import {
  parsePatch, countLines,
} from '../src/core/patch/parse.ts';
import {
  buildPatch, buildFilePatch, projectHunk, selectionFromRanges, hunksFromRanges,
  hunkPatchFor, changesFromRanges, PartialSelectionRefused,
} from '../src/core/patch/build.ts';
import { planHunk } from '../src/core/patch/hunk-plan.ts';
import { diffSpecs, HEAD, INDEX, WORKING } from '../src/core/diff/revision.ts';
import { wholeFile } from '../tests/integration/support/spec-tables.ts';
import { render } from './render.mjs';

/** Captured from git 2.55: three separated changes in a 60-line file. */
const THREE_HUNKS = [
  'diff --git a/file.txt b/file.txt',
  'index 51ed5c4..f216e18 100644',
  '--- a/file.txt',
  '+++ b/file.txt',
  '@@ -3,7 +3,7 @@ line 1',
  ' line 2', ' line 3', ' line 4', '-line 5', '+line 5 CHANGED-ONE', ' line 6', ' line 7', ' line 8',
  '@@ -28,7 +28,7 @@ line 26',
  ' line 27', ' line 28', ' line 29', '-line 30', '+line 30 CHANGED-TWO', ' line 31', ' line 32', ' line 33',
  '@@ -53,7 +53,7 @@ line 51',
  ' line 52', ' line 53', ' line 54', '-line 55', '+line 55 CHANGED-THREE', ' line 56', ' line 57', ' line 58',
  '',
].join('\n');

/** A removal plus five additions in one hunk. */
const MIXED = [
  'diff --git a/f.txt b/f.txt',
  'index de98044..d891e02 100644',
  '--- a/f.txt',
  '+++ b/f.txt',
  '@@ -1,3 +1,7 @@',
  ' a', '-b', '+ADD1', '+ADD2', '+ADD3', '+ADD4', '+ADD5', ' c',
  '',
].join('\n');

describe('parsing a unified diff', () => {
  it('finds every hunk with its header numbers', () => {
    const [file] = parsePatch(THREE_HUNKS);
    expect(file.hunks).toHaveLength(3);
    expect(file.hunks[0]).toMatchObject({ oldStart: 3, oldCount: 7, newStart: 3, newCount: 7 });
    expect(file.hunks[2].oldStart).toBe(53);
  });

  it('keeps the enclosing-function heading git puts after the @@', () => {
    expect(parsePatch(THREE_HUNKS)[0].hunks[0].heading).toBe(' line 1');
  });

  it('does not invent a context line from the trailing empty string', () => {
    // The defect that produced an unappliable patch: git's output ends with a newline,
    // and splitting yields a final '' that is not a line of the diff.
    const [file] = parsePatch(MIXED);
    expect(file.hunks[0].lines.map((l) => l.kind)).toEqual([
      'context', 'removed', 'added', 'added', 'added', 'added', 'added', 'context',
    ]);
    expect(countLines(file.hunks[0].lines)).toEqual({ old: 3, new: 7 });
  });

  it('reads both paths and the file header', () => {
    const [file] = parsePatch(MIXED);
    expect(file).toMatchObject({ oldPath: 'f.txt', newPath: 'f.txt', binary: false });
    expect(file.header).toContain('--- a/f.txt');
  });

  it('recognises a binary file, which cannot be partially staged', () => {
    const binary = parsePatch([
      'diff --git a/i.bin b/i.bin',
      'index fa7a9e0..822433c 100644',
      'Binary files a/i.bin and b/i.bin differ',
      '',
    ].join('\n'));
    expect(binary[0].binary).toBe(true);
    expect(binary[0].hunks).toEqual([]);
  });

});

/** @covers REQ-CMT-030 */
describe('UT-CMT-030 — hunk-level inclusion', () => {
  const files = parsePatch(THREE_HUNKS);

  it('emits only the selected hunk', () => {
    const patch = buildPatch(files, new Map([['file.txt', { hunks: new Set([0]) }]]));
    expect(patch).toContain('CHANGED-ONE');
    expect(patch).not.toContain('CHANGED-TWO');
    expect(patch).not.toContain('CHANGED-THREE');
  });

  it('keeps each hunk header as git wrote it when nothing is dropped', () => {
    const patch = buildPatch(files, new Map([['file.txt', { hunks: new Set([0]) }]]));
    expect(patch).toContain('@@ -3,7 +3,7 @@ line 1');
  });

  it('shifts a later hunk\'s new-side start by what earlier hunks changed', () => {
    // Both hunks selected, and the first adds no net lines, so the second is unshifted.
    const patch = buildPatch(files, new Map([['file.txt', { hunks: new Set([0, 1]) }]]));
    expect(patch).toContain('@@ -28,7 +28,7 @@');
  });

  it('returns nothing when no hunk is selected', () => {
    expect(buildFilePatch(files[0], { hunks: new Set() })).toBeNull();
  });

  it('selects the whole file when asked', () => {
    expect(wholeFile(files[0]).hunks.size).toBe(3);
  });
});

/** @covers REQ-CMT-031 */
describe('UT-CMT-031 — line-level inclusion', () => {
  const [file] = parsePatch(MIXED);
  const hunk = file.hunks[0];
  const byText = (text) => hunk.lines.find((l) => l.text === text).index;

  // Pairs: `-b` pairs with `+ADD1`; ADD2…ADD5 have no partner.
  it('takes a chosen line with its partner and drops the unchosen additions', () => {
    const lines = projectHunk(hunk, { hunks: new Set([0]), lines: new Set([`0:${byText('ADD1')}`]) });
    expect(lines.filter((l) => l.kind === 'added').map((l) => l.text)).toEqual(['ADD1']);
    expect(lines.filter((l) => l.kind === 'removed').map((l) => l.text)).toEqual(['b']);
  });

  it('chooses line by line in a pure insertion, where no line replaces another (REQ-DIF-049)', () => {
    const [insertion] = parsePatch(['diff --git a/f b/f', '--- a/f', '+++ b/f', '@@ -1,2 +1,5 @@', ' a', '+x', '+y', '+z', ' c', ''].join('\n'));
    const at = (text) => insertion.hunks[0].lines.find((l) => l.text === text).index;
    expect(projectHunk(insertion.hunks[0], { hunks: new Set([0]), lines: new Set([`0:${at('y')}`]) }).map((l) => `${l.kind}:${l.text}`))
      .toEqual(['context:a', 'added:y', 'context:c']);
    expect(projectHunk(insertion.hunks[0], { hunks: new Set([0]), lines: new Set([`0:${at('y')}`]) }, true).map((l) => `${l.kind}:${l.text}`))
      .toEqual(['context:a', 'context:x', 'added:y', 'context:z', 'context:c']);
  });

  it('refuses an addition with no partner chosen without its whole change', () => {
    expect(() => projectHunk(hunk, { hunks: new Set([0]), lines: new Set([`0:${byText('ADD2')}`]) })).toThrow(PartialSelectionRefused);
  });

  it('turns an unchosen pair into context, in its place, because the line stays', () => {
    const [pairs] = parsePatch(['diff --git a/f b/f', '--- a/f', '+++ b/f', '@@ -1,4 +1,4 @@', ' a', '-b', '-c', '+B', '+C', ' d', ''].join('\n'));
    const at = (text) => pairs.hunks[0].lines.find((l) => l.text === text).index;
    // B alone: it replaces b where b stood, and c stays — before this, B landed after c.
    expect(projectHunk(pairs.hunks[0], { hunks: new Set([0]), lines: new Set([`0:${at('B')}`]) }).map((l) => `${l.kind}:${l.text}`))
      .toEqual(['context:a', 'removed:b', 'added:B', 'context:c', 'context:d']);
    // Reversed (unstage), the unchosen pair is the new side's line.
    expect(projectHunk(pairs.hunks[0], { hunks: new Set([0]), lines: new Set([`0:${at('B')}`]) }, true).map((l) => `${l.kind}:${l.text}`))
      .toEqual(['context:a', 'removed:b', 'added:B', 'context:C', 'context:d']);
  });

  it('recomputes the counts from what survived', () => {
    const patch = buildFilePatch(file, { hunks: new Set([0]), lines: new Set([`0:${byText('ADD1')}`]) });
    expect(patch).toContain('@@ -1,3 +1,3 @@');
    expect(patch).toContain('+ADD1');
    expect(patch).not.toContain('+ADD2');
  });

  it('returns nothing when a selection leaves only context', () => {
    // Selecting no added or removed line changes nothing, and git rejects an empty hunk.
    expect(projectHunk(hunk, { hunks: new Set([0]), lines: new Set() })).toBeNull();
  });

  it('keeps the context lines, in place, around what was selected', () => {
    // **The whole projection, asserted as a list rather than by sampling it.** Context is not
    // decoration: `git apply` locates a hunk by it, and a patch that lost it applies to the wrong
    // place or not at all (CI-TST-007 deleted the pass-through branch without a red test once).
    const lines = projectHunk(hunk, { hunks: new Set([0]), lines: new Set([`0:${byText('ADD1')}`]) });
    expect(lines.map((line) => `${line.kind}:${line.text}`)).toEqual([
      'context:a',
      'removed:b',
      'added:ADD1',
      'context:c',
    ]);
  });

  it('selects every line of a hunk when no line selection is given', () => {
    const lines = projectHunk(hunk, { hunks: new Set([0]) });
    expect(lines.filter((l) => l.kind === 'added')).toHaveLength(5);
    expect(lines.filter((l) => l.kind === 'removed')).toHaveLength(1);
  });
});

/** @covers REQ-CMT-032 */
describe('mapping an editor selection to hunks and lines', () => {
  const [file] = parsePatch(MIXED);

  it('takes the added lines the selection covers', () => {
    // The hunk's new side starts at line 1: a, ADD1…ADD5, c.
    const selection = selectionFromRanges(file, [{ start: 3, end: 3 }]); // ADD2
    expect([...selection.hunks]).toEqual([0]);
    const added = file.hunks[0].lines.filter((l) => selection.lines.has(`0:${l.index}`));
    expect(added.map((l) => l.text)).toEqual(['ADD2']);
  });

  it('takes several lines across a range', () => {
    const selection = selectionFromRanges(file, [{ start: 3, end: 5 }]); // ADD2..ADD4
    const taken = file.hunks[0].lines.filter((l) => selection.lines.has(`0:${l.index}`));
    expect(taken.map((l) => l.text)).toEqual(['ADD2', 'ADD3', 'ADD4']);
  });

  it('takes a removed line when the selection sits where it was', () => {
    // 'b' was removed at the position now holding ADD1, so selecting line 2 takes both.
    const selection = selectionFromRanges(file, [{ start: 2, end: 2 }]);
    const taken = file.hunks[0].lines.filter((l) => selection.lines.has(`0:${l.index}`));
    expect(taken.map((l) => l.text)).toContain('b');
  });

  it('selects no hunk when the range covers only context', () => {
    const selection = selectionFromRanges(file, [{ start: 7, end: 7 }]); // 'c'
    expect(selection.hunks.size).toBe(0);
  });

  it('takes a whole hunk when asked, however small the selection', () => {
    const selection = hunksFromRanges(file, [{ start: 3, end: 3 }]);
    expect([...selection.hunks]).toEqual([0]);
    expect(selection.lines).toBeUndefined();
  });

  it('picks the right hunk out of several', () => {
    const [threeFile] = parsePatch(THREE_HUNKS);
    // The second hunk's new side starts at line 28.
    expect([...hunksFromRanges(threeFile, [{ start: 31, end: 31 }]).hunks]).toEqual([1]);
  });
});

/**
 * REQ-DIF-043's entry point, and the corners of the builder around it.
 *
 * @covers REQ-DIF-043
 *
 * Written because `CI-TST-007` said so. Mutation testing reported `hunkPatchFor` — the
 * function REQ-DIF-043 is implemented by — with **no coverage at all**: every mutant in it
 * survived because no test ever entered it. So did the binary-file refusal, the empty-side
 * `@@` range, and `no-newline` rendering. Each of those is a way of handing `git apply`
 * something wrong in the module whose whole rationale is that a silently wrong result
 * destroys the user's work.
 */
describe('UT-DIF-043 — the patch for whichever hunks a selection touches', () => {
  it('compares the two sides the diff tab shows, the index included', () => {
    // The Staged pane is HEAD | index: it was `git diff HEAD`, HEAD against the working tree.
    expect(diffSpecs(HEAD, INDEX)).toEqual({ flags: ['--cached'], revs: ['HEAD'] });
    expect(diffSpecs(INDEX, WORKING)).toEqual({ flags: [], revs: [] });
    expect(diffSpecs(HEAD, WORKING)).toEqual({ flags: [], revs: ['HEAD'] });
    expect(diffSpecs({ kind: 'commit', rev: 'a1' }, { kind: 'commit', rev: 'b2' })).toEqual({ flags: [], revs: ['a1', 'b2'] });
    // Reversed pairs keep left → right with -R; the same side twice cannot be compared.
    expect(diffSpecs(INDEX, HEAD)).toEqual({ flags: ['--cached', '-R'], revs: ['HEAD'] });
    expect(diffSpecs(WORKING, INDEX)).toEqual({ flags: ['-R'], revs: [] });
    expect(diffSpecs(WORKING, WORKING)).toBeNull();
  });

  /** Two hunks, so a selection in one must not carry the other. */
  const TWO = [
    'diff --git a/f.txt b/f.txt',
    'index 1111111..2222222 100644',
    '--- a/f.txt',
    '+++ b/f.txt',
    '@@ -1,3 +1,3 @@',
    ' a', '-b', '+B', ' c',
    '@@ -10,3 +10,3 @@',
    ' x', '-y', '+Y', ' z',
    '',
  ].join('\n');

  it('takes the hunk the range is inside and leaves the other alone', () => {
    const patch = hunkPatchFor(TWO, 'f.txt', [{ start: 2, end: 2 }]);
    expect(patch).toContain('-b');
    expect(patch).toContain('+B');
    expect(patch, 'the second hunk came along for the ride').not.toContain('+Y');
  });

  it('finds the file by its new path, its old path, or by being the only one', () => {
    // The new path is the side the editor's line numbers belong to, so it is tried first;
    // the other two are what make a rename and a single-file diff still work.
    expect(hunkPatchFor(TWO, 'f.txt', [{ start: 2, end: 2 }])).not.toBe(null);
    const renamed = TWO.replace('--- a/f.txt', '--- a/old.txt');
    expect(hunkPatchFor(renamed, 'old.txt', [{ start: 2, end: 2 }])).not.toBe(null);
    expect(hunkPatchFor(TWO, 'a-name-the-diff-never-mentions.txt', [{ start: 2, end: 2 }]))
      .not.toBe(null);
  });

  it('reads a left-pane line as the old side\'s number', () => {
    // Three lines added at the top, then a change further down: the old file's line 10 is the
    // new file's line 13. A caret in the left pane on old line 10 means the second hunk.
    const SHIFTED = [
      'diff --git a/s.txt b/s.txt', '--- a/s.txt', '+++ b/s.txt',
      '@@ -1,2 +1,5 @@', '+n1', '+n2', '+n3', ' a', ' b',
      '@@ -9,3 +12,3 @@', ' x', '-y', '+Y', ' z',
      '',
    ].join('\n');
    const left = hunkPatchFor(SHIFTED, 's.txt', [{ start: 10, end: 10 }], 'old');
    expect(left).toContain('+Y');
    expect(left).not.toContain('+n1');
    // The control: the same number read as a right-hand line is in neither hunk — what the
    // command did with a left-pane caret before (`There is no change under the cursor`).
    expect(hunkPatchFor(SHIFTED, 's.txt', [{ start: 10, end: 10 }])).toBe(null);
    // And the right-hand number of that line still finds it.
    expect(hunkPatchFor(SHIFTED, 's.txt', [{ start: 13, end: 13 }])).toContain('+Y');
    // An added line has no old number; in the left pane it is taken where it would sit.
    expect(hunkPatchFor(SHIFTED, 's.txt', [{ start: 1, end: 1 }], 'old')).toContain('+n1');
  });

  it('reads the caret where the command was invoked, not where it moved while git ran', async () => {
    // The release gate's failure: the caret was on the middle change when Revert This Hunk ran,
    // and VS Code's diff editor moved it while the command awaited `git diff`. A fake editor
    // whose caret moves during the diff: the plan must take the invoked line.
    const caret = () => {
      const editor = { line: 11 };
      return {
        ranges: () => [{ start: editor.line, end: editor.line }],
        diff: async () => {
          editor.line = 50; // where the caret is by the time git answers: outside every hunk
          return { exitCode: 0, stdout: TWO, stderr: '' };
        },
      };
    };
    const now = caret();
    const plan = await planHunk('f.txt', now.ranges, 'new', now.diff);
    expect(plan.kind).toBe('patch');
    expect(plan.patch).toContain('+Y');
    // The control, the old order — diff first, caret after — finds no change.
    const old = caret();
    const answered = await old.diff();
    expect(hunkPatchFor(answered.stdout, 'f.txt', old.ranges(), 'new')).toBe(null);
  });

  it('says git failed, with its exit code, instead of "no change"', async () => {
    const plan = await planHunk('f.txt', () => [{ start: 11, end: 11 }], 'new',
      async () => ({ exitCode: 128, stdout: '', stderr: 'fatal: bad object deadbeef\n' }));
    expect(plan).toEqual({ kind: 'git-failed', exitCode: 128, stderr: 'fatal: bad object deadbeef\n' });
    // An empty diff that succeeded is a real "no change".
    expect(await planHunk('f.txt', () => [{ start: 11, end: 11 }], 'new',
      async () => ({ exitCode: 0, stdout: '', stderr: '' }))).toEqual({ kind: 'none' });
  });

  it('refuses rather than returning an empty patch', () => {
    // **The distinction this function exists for.** `git apply` accepts an empty patch and
    // reports success, so returning one would tell the user their hunk was applied when
    // nothing was. A range on a context line and a path no diff mentions are both refusals.
    // Line 50 is past both hunks. A *context* line inside a hunk is not a refusal — the
    // function's contract is the hunks a selection touches, and touching a hunk anywhere
    // takes it — which is why the range here is outside them rather than on a ` ` line.
    expect(hunkPatchFor(TWO, 'f.txt', [{ start: 50, end: 50 }])).toBe(null);
    expect(hunkPatchFor(TWO, 'f.txt', [])).toBe(null);
    const twoFiles = `${TWO}${TWO.replace(/f\.txt/g, 'g.txt')}`;
    expect(hunkPatchFor(twoFiles, 'no-such.txt', [{ start: 2, end: 2 }])).toBe(null);
  });

  it('refuses a binary file, which has no hunks to choose between', () => {
    // All or nothing: a partial selection cannot be expressed in a binary diff, and a patch
    // that pretended otherwise would be one git rejects — or worse, accepts.
    const binary = [
      'diff --git a/img.png b/img.png',
      'index 1111111..2222222 100644',
      'Binary files a/img.png and b/img.png differ',
      '',
    ].join('\n');
    const [file] = parsePatch(binary);
    expect(file.binary, 'the fixture is not what this test is about').toBe(true);
    expect(buildFilePatch(file, wholeFile(file))).toBe(null);
  });

  it('writes a created file the way git writes one', () => {
    // A file created from nothing: the old side has no lines, and git spells that `-0,0`.
    // The *new* side has two, and a side with lines in it cannot start at zero — `git diff`
    // writes `@@ -0,0 +1,2 @@` here. The builder wrote `+0,2`, from `oldStart + offset` with
    // both zero, and that is what this test was written to catch.
    //
    // Said exactly: **`git apply` accepts `+0,2` and produces the right file** — verified
    // against git 2.55, both spellings applied and both gave `one\ntwo`. So this was a
    // divergence from git's spelling and not a patch git rejects, which is why it is worth
    // a line here and was not worth a claim that partial staging was broken.
    const created = [
      'diff --git a/new.txt b/new.txt',
      'new file mode 100644',
      'index 0000000..3333333',
      '--- /dev/null',
      '+++ b/new.txt',
      '@@ -0,0 +1,2 @@',
      '+one', '+two',
      '',
    ].join('\n');
    const [file] = parsePatch(created);
    const patch = buildFilePatch(file, wholeFile(file));
    expect(patch).toContain('@@ -0,0 +1,2 @@');
  });

  it('writes a deleted file the way git writes one, and both shapes the same when unstaged or rolled back', () => {
    // Captured from `git rm` and `git add` of a new file with `git diff --cached` (git 2.56); the
    // builder's patches, forward and with `--reverse`, were each checked with `git apply --cached [--reverse]`.
    const deleted = [
      'diff --git a/gone.txt b/gone.txt', 'deleted file mode 100644', 'index 814f4a4..0000000', '--- a/gone.txt', '+++ /dev/null',
      '@@ -1,2 +0,0 @@', '-one', '-two', '',
    ].join('\n');
    const created = [
      'diff --git a/new.txt b/new.txt', 'new file mode 100644', 'index 0000000..814f4a4', '--- /dev/null', '+++ b/new.txt',
      '@@ -0,0 +1,2 @@', '+one', '+two', '',
    ].join('\n');
    for (const diff of [deleted, created]) {
      const [file] = parsePatch(diff);
      expect(buildFilePatch(file, wholeFile(file))).toBe(diff);
      expect(buildFilePatch(file, wholeFile(file), true)).toBe(diff);
    }
  });

  it('passes a no-newline marker through unchanged', () => {
    // `\\ No newline at end of file` is git's own line and carries no leading space, `+` or
    // `-`. Rendering it like a context line would add one and produce a patch git refuses.
    const noNewline = [
      'diff --git a/f.txt b/f.txt',
      'index 1111111..2222222 100644',
      '--- a/f.txt',
      '+++ b/f.txt',
      '@@ -1,1 +1,1 @@',
      '-a',
      '+b',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    const [file] = parsePatch(noNewline);
    const patch = buildFilePatch(file, wholeFile(file));
    expect(patch).toContain('\\ No newline at end of file');
    expect(patch, 'the marker was rendered as a context line').not.toContain(' \\ No newline');
  });
});

/** @covers REQ-CMT-031, REQ-EDT-007 */
describe('UT-CMT-031 — a partial patch fits the side git applies it to', () => {
  const two = parsePatch([
    'diff --git a/f b/f', '--- a/f', '+++ b/f', '@@ -1,7 +1,7 @@',
    ' l1', '-l2', '+L2', ' l3', ' l4', '-l5', '+L5', ' l6', '',
  ].join('\n'))[0];
  const body = (patch) => patch.split('\n').filter((line) => /^[ +-]/.test(line) && !/^(---|\+\+\+) /.test(line));

  it('keeps the unselected change as it is on the side a reverse apply is matched against', () => {
    const first = selectionFromRanges(two, [{ start: 2, end: 2 }]);
    // Forward (stage): matched against the old side, so the other change's old line is context.
    expect(body(buildFilePatch(two, first))).toEqual([' l1', '-l2', '+L2', ' l3', ' l4', ' l5', ' l6']);
    // Reverse (unstage, roll back): matched against the new side, so its new line is context.
    // The forward projection put `l5` there, which the file does not have.
    expect(body(buildFilePatch(two, first, true))).toEqual([' l1', '-l2', '+L2', ' l3', ' l4', ' L5', ' l6']);
    expect(buildFilePatch(two, first, true).split('\n').find((line) => line.startsWith('@@'))).toBe('@@ -1,6 +1,6 @@');
  });

  it('takes the change the widget is on, not every change git merged into its hunk', () => {
    expect([...changesFromRanges(two, [{ start: 5, end: 5 }]).lines].sort()).toEqual(['0:5', '0:6']);
    // The control: the whole-hunk selection takes both changes.
    expect(hunksFromRanges(two, [{ start: 5, end: 5 }]).lines).toBeUndefined();
  });

  it('keeps a no-newline marker only on the line that still ends its side, and refuses an unpaired line', () => {
    const tail = parsePatch([
      'diff --git a/f b/f', '--- a/f', '+++ b/f', '@@ -1,2 +1,3 @@',
      ' a', '-last', '\\ No newline at end of file', '+last', '+new', '',
    ].join('\n'))[0];
    // `new` has no partner (`-last` pairs with `+last`): alone it is refused, not approximated.
    expect(() => buildFilePatch(tail, selectionFromRanges(tail, [{ start: 3, end: 3 }]))).toThrow(PartialSelectionRefused);
    // The whole change is taken as it is.
    expect(buildFilePatch(tail, selectionFromRanges(tail, [{ start: 2, end: 3 }])).split('\n').slice(4, 9))
      .toEqual([' a', '-last', '\\ No newline at end of file', '+last', '+new']);
    // The review's fixture: `a b c` became `a B C`, neither with a final newline.
    const two = parsePatch([
      'diff --git a/f b/f', '--- a/f', '+++ b/f', '@@ -1,3 +1,3 @@',
      ' a', '-b', '-c', '\\ No newline at end of file', '+B', '+C', '\\ No newline at end of file', '',
    ].join('\n'))[0];
    // C alone: `c` → `C`, `b` stays, both ends keep their marker.
    expect(buildFilePatch(two, selectionFromRanges(two, [{ start: 3, end: 3 }])).split('\n').slice(4, 10))
      .toEqual([' a', ' b', '-c', '\\ No newline at end of file', '+C', '\\ No newline at end of file']);
    // B alone: `b` → `B` in place, `c` stays the last line with no newline.
    expect(buildFilePatch(two, selectionFromRanges(two, [{ start: 2, end: 2 }])).split('\n').slice(4, 9))
      .toEqual([' a', '-b', '+B', ' c', '\\ No newline at end of file']);
  });
});

/** @covers REQ-CMT-031 */
describe('UT-CMT-031 — what a staged or rolled-back change was built from, and what it covers', async () => {
  const { indexBlobOf, stagedBlobOf } = await import('../src/core/patch/parse.ts');
  const { selectedSpans, changesFromRanges } = await import('../src/core/patch/build.ts');
  const DIFF = [
    'diff --git a/f.txt b/f.txt',
    'index 1111111111111111111111111111111111111111..2222222222222222222222222222222222222222 100644',
    '--- a/f.txt', '+++ b/f.txt',
    '@@ -1,6 +1,6 @@', ' a', '-b', '+B', ' c', ' d', '-e', '+E', ' f', '',
  ].join('\n');

  it('reads the blob ids of both sides from the full index line, and the stage-0 blob from ls-files -s', () => {
    const [file] = parsePatch(DIFF);
    expect(indexBlobOf(file, 'old')).toBe('1111111111111111111111111111111111111111');
    expect(indexBlobOf(file, 'new')).toBe('2222222222222222222222222222222222222222');
    expect(indexBlobOf({ ...file, header: [] }, 'old')).toBeNull();
    expect(stagedBlobOf('100644 3333333333333333333333333333333333333333 0\tf.txt\n')).toBe('3333333333333333333333333333333333333333');
    // A conflicted path has no stage 0: nothing to stage against.
    expect(stagedBlobOf('100644 4444444444444444444444444444444444444444 1\tf.txt\n')).toBeNull();
  });

  it('takes an intent-to-add entry, all zeros in the diff and the empty blob in the index, as the same', async () => {
    const { sameIndexEntry } = await import('../src/core/patch/parse.ts');
    expect(sameIndexEntry('0'.repeat(40), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')).toBe(true);
    expect(sameIndexEntry('0'.repeat(64), '473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813')).toBe(true);
    // The control: zeros against another blob, or a hash format the length does not name, is not.
    expect(sameIndexEntry('0'.repeat(40), '1'.repeat(40))).toBe(false);
    expect(sameIndexEntry('0'.repeat(64), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')).toBe(false);
    expect(sameIndexEntry('a'.repeat(40), 'a'.repeat(40))).toBe(true);
    expect(sameIndexEntry(null, 'a'.repeat(40))).toBe(false);
  });

  it('names the new-side lines a selection takes, and the removed lines it brings back', () => {
    const [file] = parsePatch(DIFF);
    // The widget on line 5 (E): that change only, though git's hunk holds both.
    expect(selectedSpans(file, changesFromRanges(file, [{ start: 5, end: 5 }]))).toEqual({ lines: [[5, 5]], restored: 1, after: 4 });
    expect(selectedSpans(file, { hunks: new Set([0]) })).toEqual({ lines: [[2, 2], [5, 5]], restored: 2, after: 1 });
  });
});
