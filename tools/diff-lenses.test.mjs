/**
 * The lenses a working-tree diff carries, and what an empty selection stages.
 *
 * @covers REQ-DIF-047, REQ-DIF-049
 */

import { describe, it, expect } from 'vitest';
import { parsePatch } from '../src/core/patch/parse.ts';
import {
  diffLenses, changeOf, fallbackRange, fallbackNotice, lineLenses, CHECKED, UNCHECKED,
} from '../src/core/diff/lenses.ts';
import { renderMessage } from '../src/core/l10n/render.ts';

/** `l10n.t` with no bundle loaded is the identity, which is what a test should measure. */
const text = (value) => renderMessage(value, (pattern) => pattern, 'en');

/** Real `git diff` output: two changes, the second a pure deletion. */
const TWO = parsePatch([
  'diff --git a/file.txt b/file.txt',
  'index 51ed5c4..f216e18 100644',
  '--- a/file.txt',
  '+++ b/file.txt',
  '@@ -3,7 +3,8 @@ line 1',
  ' line 2', ' line 3', ' line 4', '+added', '-line 5', '+line 5 CHANGED', ' line 6', ' line 7', ' line 8',
  '@@ -28,5 +29,4 @@ line 26',
  ' line 27', ' line 28', '-line 29', ' line 30', ' line 31',
  '',
].join('\n'))[0];

describe('UT-DIF-047 — the lens positions and their counts', () => {
  it('heads the file with what git counts, not with a tally of its own', () => {
    // REQ-CMT-023: the index is the model, so `staged` is `git diff --cached`'s answer and
    // the header never adds a third state beside the working tree and the index.
    const [header] = diffLenses(TWO, { changes: 3, staged: 1 });
    expect(header.line).toBe(1);
    expect(header.command).toBe(null);
    expect(text(header.title)).toBe('3 changes · 1 staged');
  });

  it('pluralises on the count rather than appending an (s)', () => {
    expect(text(diffLenses(TWO, { changes: 1, staged: 0 })[0].title)).toBe('1 change · 0 staged');
    expect(text(diffLenses(TWO, { changes: 0, staged: 0 })[0].title)).toBe('0 changes · 0 staged');
  });

  it('offers stage and discard on each change, and nothing between them', () => {
    // On the first changed line of each hunk — 6 and 31 — and not on the hunk's own start,
    // which is three lines of context earlier at 3 and 29.
    const lenses = diffLenses(TWO, { changes: 2, staged: 0 }).slice(1);
    expect(lenses.map((lens) => [lens.line, lens.command])).toEqual([
      [6, 'gongjubao.stageChange'],
      [6, 'gongjubao.rollbackChange'],
      [31, 'gongjubao.stageChange'],
      [31, 'gongjubao.rollbackChange'],
    ]);
  });

  it('hands the commands the invocation they already understand', () => {
    // REQ-DIF-047 forbids a second way to build a partial patch, so the lens carries the
    // `(uri, changes, index)` shape REQ-EDT-007 defined and adds nothing to it.
    expect(changeOf(TWO, 0)).toEqual({
      originalStartLineNumber: 3,
      originalEndLineNumber: 9,
      modifiedStartLineNumber: 3,
      modifiedEndLineNumber: 10,
    });
  });

  it('anchors a pure deletion at the line that follows it, with no modified extent', () => {
    // A deletion occupies no line of its own. VS Code says so with `modifiedEndLineNumber`
    // of 0, and a lens claiming an extent would highlight an unrelated line.
    expect(changeOf(TWO, 1)).toMatchObject({
      modifiedStartLineNumber: 29,
      modifiedEndLineNumber: 0,
      originalStartLineNumber: 28,
      originalEndLineNumber: 32,
    });
  });

  it('still counts a binary file, and offers nothing to click on it', () => {
    const binary = parsePatch([
      'diff --git a/img.png b/img.png',
      'index 1111111..2222222 100644',
      'Binary files a/img.png and b/img.png differ',
      '',
    ].join('\n'))[0];
    expect(diffLenses(binary, { changes: 1, staged: 0 })).toHaveLength(1);
    expect(diffLenses(null, { changes: 0, staged: 2 })).toHaveLength(1);
  });
});

describe('UT-DIF-049 — one lens per changed line', () => {
  it('puts a + on every added line, and none on a removed one', () => {
    // The gutter toolbar cannot do this: it renders
    // at most three buttons and its rows are a static contribution. A lens can vary with the
    // content, so this is where N lines get N affordances.
    //
    // TWO's first hunk adds `added` at 6 and `line 5 CHANGED` at 7; its second hunk only
    // removes, so it contributes nothing here — a removed line occupies no line on the
    // modified side and a lens for it would sit on whichever line now follows.
    expect(lineLenses(TWO).map((lens) => [lens.line, text(lens.title), lens.command])).toEqual([
      [6, UNCHECKED, 'gongjubao.stageChange'],
      [7, UNCHECKED, 'gongjubao.stageChange'],
    ]);
  });

  it('ticks the box and offers the other direction once the line is staged', () => {
    // The two states come from two different diffs — `git diff` for unticked, `git diff
    // --cached` for ticked — so the glyph and the command move together and there is no
    // third state where the box disagrees with what clicking it would do.
    expect(lineLenses(TWO, true).map((lens) => [text(lens.title), lens.command])).toEqual([
      [CHECKED, 'gongjubao.unstageChange'],
      [CHECKED, 'gongjubao.unstageChange'],
    ]);
    expect(CHECKED).not.toBe(UNCHECKED);
  });

  it('gives each one a single-line change, so it stages that line and no other', () => {
    const [first] = lineLenses(TWO);
    expect(first.change).toMatchObject({ modifiedStartLineNumber: 6, modifiedEndLineNumber: 6 });
    // No old-side extent: this stages an addition, and git says so with a count of 0, which
    // is `originalEndLineNumber` one below `originalStartLineNumber`.
    expect(first.change.originalEndLineNumber).toBe(first.change.originalStartLineNumber - 1);
  });

  it('offers nothing for a file with no hunks at all', () => {
    const binary = parsePatch([
      'diff --git a/img.png b/img.png',
      'index 1111111..2222222 100644',
      'Binary files a/img.png and b/img.png differ',
      '',
    ].join('\n'))[0];
    expect(lineLenses(binary)).toEqual([]);
  });
});

describe('UT-DIF-049 — an empty selection takes the hunk, and says which', () => {
  it('names the changed lines, not the hunk with its context around them', () => {
    // The first hunk spans lines 3–10 and only 6–7 changed. Reporting the extent would say
    // "lines 3–10 were staged" for a one-line edit, which is the over-statement the message
    // exists to prevent.
    expect(fallbackRange(TWO, 6)).toEqual({ start: 6, end: 7 });
    expect(fallbackRange(TWO, 7)).toEqual({ start: 6, end: 7 });
    // A pure deletion is anchored at the line it used to precede — which is *after* the
    // hunk's two leading context lines, not at the hunk's own start.
    expect(fallbackRange(TWO, 31)).toEqual({ start: 31, end: 31 });
  });

  it('resolves nothing for a caret that stages nothing', () => {
    // Asked of `selectionFromRanges`, so this answers null in exactly the cases staging
    // reports "the selection covers no change" — a context line inside a hunk (5), and a
    // line outside every hunk (20). A second opinion would name one hunk and stage another.
    expect(fallbackRange(TWO, 5)).toBe(null);
    expect(fallbackRange(TWO, 20)).toBe(null);
    // And line 29 is the deletion hunk's first *context* line, not the deletion.
    expect(fallbackRange(TWO, 29)).toBe(null);
  });

  it('names the extent it took, in the singular when it is one line', () => {
    expect(text(fallbackNotice({ start: 6, end: 7 })))
      .toBe('No selection, so the change at lines 6–7 was staged.');
    expect(text(fallbackNotice({ start: 31, end: 31 })))
      .toBe('No selection, so the change at line 31 was staged.');
  });
});
