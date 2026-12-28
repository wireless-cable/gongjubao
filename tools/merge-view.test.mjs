import { describe, it, expect } from 'vitest';
import {
  parseConflicts, resolvedLines, stageArgs, shouldContributeLenses, LENS_ACTIONS, BUILT_IN_CODE_LENS_SETTING, isResolution, RESOLUTIONS,
} from '../src/core/conflicts/markers.ts';
import { EditorState } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import {
  autoResolution, incomingSideOf, sideAt, sideActions, mergeTitle, MERGE_PANES,
  EXIT_WITHOUT_APPLYING, CANCEL_FILE_MERGE,
} from '../src/core/conflicts/merge-session.ts';
import { isBoxes } from '../src/core/conflicts/merge-page.ts';
import { mergeModel, conflictExtensions, decide, remaining, conflictsLeft, nextConflict, boxes } from '../src/webview/merge-state.ts';

// Copied from a measured merge on git 2.55, default `merge.conflictStyle`.
const PLAIN = ['one', '<<<<<<< HEAD', 'MINE', '=======', 'OTHER', '>>>>>>> other', 'three'].join('\n');

// The same merge with `merge.conflictStyle=diff3`, which is the only way a base appears.
const DIFF3 = [
  'one', '<<<<<<< HEAD', 'MINE', '||||||| 966cad0', 'two', '=======', 'OTHER', '>>>>>>> other', 'three',
].join('\n');

/** @covers REQ-CNF-020 */
describe('UT-CNF-020 — conflict markers, as git actually writes them', () => {
  it('takes a resolution from a command\'s arguments only when it names one of the five', () => {
    for (const each of RESOLUTIONS) expect(isResolution(each), each).toBe(true);
    for (const value of ['Ours', 'mine', '', undefined, null, 1, ['ours'], { toString: () => 'ours' }, 'constructor']) expect(isResolution(value), String(value)).toBe(false);
    // Each of the five resolves a chunk to its own lines, so none falls through `resolvedLines`.
    const chunk = parseConflicts(DIFF3)[0];
    expect(RESOLUTIONS.map((each) => resolvedLines(chunk, each))).toEqual([['MINE'], ['OTHER'], ['MINE', 'OTHER'], ['OTHER', 'MINE'], ['two']]);
  });

  it('resolves several conflicts without the later ones drifting (what Save writes)', () => {
    // The merge view no longer reads markers; its merged text is what Save writes.
    const { model, state: opened } = merged(...THREE);
    let state = opened;
    for (const n of [2, 0]) {
      state = step(state, decide(state, model.infos, n, 'ours', 'take'));
      state = step(state, decide(state, model.infos, n, 'theirs', 'take'));
    }
    expect(state.sliceDoc()).toBe('a\nO1\nT1\nb\nx2\nc\nO3\nT3\nd\n');
    expect(state.sliceDoc()).not.toContain('<<<<<<<');
  });

  it('reads a default-style block, which has no base', () => {
    // git's default `merge.conflictStyle` is `merge`, which writes no `|||||||` line at all.
    const [chunk] = parseConflicts(PLAIN);
    expect(chunk.ours).toEqual(['MINE']);
    expect(chunk.theirs).toEqual(['OTHER']);
    expect(chunk.base).toBeNull();
    expect(chunk.oursLabel).toBe('HEAD');
    expect(chunk.theirsLabel).toBe('other');
    expect([chunk.start, chunk.end]).toEqual([1, 5]);
  });

  it('reads the base section when diff3 style produced one', () => {
    const [chunk] = parseConflicts(DIFF3);
    expect(chunk.base).toEqual(['two']);
    expect(chunk.ours).toEqual(['MINE']);
    expect(chunk.theirs).toEqual(['OTHER']);
  });

  it('skips a block that never closes rather than guessing its extent', () => {
    // Offering to "resolve" a region whose end we invented would write the wrong bytes into
    // somebody's source file.
    expect(parseConflicts('a\n<<<<<<< HEAD\nb\n=======\nc\n')).toEqual([]);
  });

  it('reads a marker only as git writes it, seven characters then a space or the end', () => {
    // An RST or Markdown heading underline inside a side is content. Read by prefix it was the
    // separator, and Accept Yours kept "Intro" alone: the underline and the body were lost.
    const underline = ['<<<<<<< HEAD', 'Intro', '==========', 'mine body', '=======', 'Intro', '>>>>>>>>>>',
      'their body', '>>>>>>> other', ''].join('\n');
    const [chunk] = parseConflicts(underline);
    expect(chunk.ours).toEqual(['Intro', '==========', 'mine body']);
    expect(chunk.theirs).toEqual(['Intro', '>>>>>>>>>>', 'their body']);
    expect(resolvedLines(chunk, 'ours')).toEqual(['Intro', '==========', 'mine body']);
    // A checkout with CRLF line endings still has its markers read.
    expect(parseConflicts(PLAIN.replace(/\n/g, '\r\n'))).toHaveLength(1);
    expect(parseConflicts('a\n<<<<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> x\n')).toEqual([]);
  });

  it('finds several blocks in one file', () => {
    const two = `${PLAIN}\n${PLAIN}`;
    expect(parseConflicts(two)).toHaveLength(2);
  });

  it('reads the three sides from the index, whatever marker style is set', () => {
    // The base pane cannot come from the file by default, so it comes from where git keeps
    // all three regardless: stages 1, 2 and 3.
    expect(stageArgs(1, 'src/a.ts')).toEqual(['show', ':1:src/a.ts']);
    expect(stageArgs(3, 'src/a.ts')).toEqual(['show', ':3:src/a.ts']);
  });
});


/** The merged editor's state as the page builds it, for the tests of the amended requirements. */
function merged(base, ours, theirs) {
  const model = mergeModel({ base, ours, theirs });
  return { model, state: EditorState.create({ doc: model.text, extensions: [history(), conflictExtensions(model)] }) };
}
const step = (state, spec) => state.update(spec).state;
const undone = (state) => {
  let after = state;
  undo({ state, dispatch: (transaction) => { after = transaction.state; } });
  return after;
};
// Three conflicts, one line each, between unchanged lines.
const THREE = ['a\nx1\nb\nx2\nc\nx3\nd\n', 'a\nO1\nb\nO2\nc\nO3\nd\n', 'a\nT1\nb\nT2\nc\nT3\nd\n'];

/** @covers REQ-CNF-043 */
describe('UT-CNF-043 — the view opened again holds the work that was not saved', () => {
  it('goes on from the text and the boxes that the page reported', () => {
    const { model, state: opened } = merged(...THREE);
    let state = step(opened, decide(opened, model.infos, 0, 'ours', 'take'));
    state = step(state, decide(state, model.infos, 0, 'theirs', 'deny'));
    // One side only of the second conflict, and a typed line.
    state = step(state, decide(state, model.infos, 1, 'theirs', 'take'));
    state = step(state, { changes: { from: state.doc.length, insert: 'typed\n' } });
    // As two messages carry them.
    const kept = JSON.parse(JSON.stringify({ text: state.sliceDoc(), boxes: state.field(boxes) }));
    expect(isBoxes(kept.boxes)).toBe(true);
    let again = EditorState.create({ doc: kept.text, extensions: [history(), conflictExtensions({ ...model, ...kept })] });
    expect([again.sliceDoc(), again.field(boxes), remaining(again)]).toEqual([state.sliceDoc(), state.field(boxes), 2]);
    for (const [n, side] of [[1, 'ours'], [2, 'ours'], [2, 'theirs']]) again = step(again, decide(again, model.infos, n, side, 'take'));
    expect([again.sliceDoc(), remaining(again)]).toEqual(['a\nO1\nb\nT2\nO2\nc\nO3\nT3\nd\ntyped\n', 0]);
  });

  it('takes boxes from a page only when they are boxes', () => {
    const [box] = merged(...THREE).model.boxes;
    expect(isBoxes([box]) && isBoxes([])).toBe(true);
    for (const other of [undefined, null, {}, 'x', [null], [1], [{ ...box, from: -1 }], [{ ...box, to: '3' }], [{ ...box, n: 0.5 }], [{ ...box, order: 'ours' }], [{ ...box, resolved: 1 }]]) {
      expect(isBoxes(other), JSON.stringify(other)).toBe(false);
    }
  });
});

/** @covers REQ-CNF-011 */
describe('UT-CNF-011 — the count, and what it counts (a conflict counts until both sides are decided)', () => {
  it('counts open conflicts only, not one-sided changes, and says when none is left', () => {
    let { model, state } = merged('a\nb\nc\n', 'A\nb\nC1\n', 'a\nb\nC2\n');
    expect(conflictsLeft(state)).toBe('1 conflict left');
    state = step(state, decide(state, model.infos, 0, 'ours', 'take'));
    expect(conflictsLeft(state)).toBe('1 conflict left');
    state = step(state, decide(state, model.infos, 0, 'theirs', 'deny'));
    expect(conflictsLeft(state)).toBe('All conflicts resolved');
    expect(conflictsLeft(merged(...THREE).state)).toBe('3 conflicts left');
  });
});

/** @covers REQ-CNF-012 */
describe('UT-CNF-012 — every decision is reversible (N7: take and deny per side, Reset is Undo)', () => {
  it('undoes a resolution back to the open conflict, and a one-sided decision back to none', () => {
    const { model, state: opened } = merged(...THREE);
    let state = step(opened, decide(opened, model.infos, 1, 'theirs', 'take'));
    state = step(state, decide(state, model.infos, 1, 'ours', 'deny'));
    expect(state.sliceDoc()).toContain('\nT2\n');
    state = undone(state);
    expect(state.sliceDoc()).toBe(opened.sliceDoc());
    expect(state.field(boxes)[1]).toMatchObject({ theirs: 'take', ours: null, resolved: false });
    state = undone(state);
    expect(state.field(boxes)[1]).toMatchObject({ theirs: null, ours: null });
  });
});

/** @covers REQ-CNF-013 */
describe('UT-CNF-013 — non-conflicting changes are merged when the tab opens', () => {
  it('has each one-sided change in the merged text and leaves the conflict open', () => {
    const { state } = merged('a\nb\nc\nd\ne\n', 'A\nb\nC1\nd\ne\n', 'a\nb\nC2\nd\nE\n');
    expect(state.sliceDoc()).toBe('A\nb\nc\nd\nE\n');
    expect(remaining(state)).toBe(1);
  });
});

/** @covers REQ-CNF-014 */
describe('UT-CNF-014 — whitespace-only conflicts, counted not hidden', () => {
  it('takes ours where the sides differ only in whitespace', () => {
    expect(autoResolution(['if (a) {'], ['if(a){'])).toEqual({ lines: ['if (a) {'], order: ['ours'] });
  });

  it('counts a line-ending difference as whitespace, which is half the requirement', () => {
    // `\r` is in `\s`; a future `replace(/ +/g, '')` would look like the same normalisation and would not be.
    expect(autoResolution(['x\r'], ['x'])).not.toBeNull();
  });

  it('leaves a real difference alone — the control', () => {
    expect(autoResolution(['x'], ['y'])).toBeNull();
  });

  it('does not call two empty sides a whitespace difference', () => {
    // That is a deletion on both sides, and resolving it silently would hide it.
    expect(autoResolution([''], ['   '])).toBeNull();
  });
});

/** @covers REQ-CNF-016 */
describe('UT-CNF-016 — navigation visits open conflicts only and says when it wrapped', () => {
  it('skips a resolved conflict, and wraps past the last with the wrap said', () => {
    const { model, state: opened } = merged(...THREE);
    let state = step(opened, decide(opened, model.infos, 1, 'ours', 'take'));
    state = step(state, decide(state, model.infos, 1, 'theirs', 'deny'));
    const first = nextConflict(state, null, 1);
    expect(first).toMatchObject({ box: { n: 0 }, wrapped: false });
    const second = nextConflict(state, first.box.n, 1);
    expect(second).toMatchObject({ box: { n: 2 }, wrapped: false });
    expect(nextConflict(state, second.box.n, 1)).toMatchObject({ box: { n: 0 }, wrapped: true });
    expect(nextConflict(state, 0, -1)).toMatchObject({ box: { n: 2 }, wrapped: true });
  });

  it('finds nothing once every conflict is resolved', () => {
    const { state } = merged('a\n', 'a\n', 'a\n');
    expect(nextConflict(state, null, 1)).toBeNull();
  });
});

/** @covers REQ-CNF-017 */
describe('UT-CNF-017 — the exit guard keeps the verified wording', () => {
  it('asks with the reference implementation\'s dialog, title and detail', () => {
    expect(EXIT_WITHOUT_APPLYING).toBe('Are you sure you want to exit without applying changes?');
    expect(CANCEL_FILE_MERGE).toBe('Cancel File Merge');
    expect(mergeTitle('src/app.ts')).toBe('Merge src/app.ts');
    expect(mergeTitle('src/a\u202epp.ts')).toBe('Merge src/a⟨U+202E⟩pp.ts');
  });
});

/** @covers REQ-CNF-040 */
describe('UT-CNF-040 — which side is which is a setting, and everything follows it', () => {
  it('reads the setting safely, right unless it says left (the current branch left, incoming right)', () => {
    expect(incomingSideOf('right')).toBe('right');
    expect(incomingSideOf('left')).toBe('left');
    expect(incomingSideOf(undefined)).toBe('right');
    expect(incomingSideOf('up')).toBe('right');
  });

  it('puts ours left by default and swaps both columns with `left`', () => {
    expect([sideAt('left', 'right'), sideAt('right', 'right')]).toEqual(['ours', 'theirs']);
    expect([sideAt('left', 'left'), sideAt('right', 'left')]).toEqual(['theirs', 'ours']);
    expect(MERGE_PANES.base).toBe('Base version');
  });
});

/** @covers REQ-CNF-042 */
describe('UT-CNF-042 — every side named by its role, take and deny alike', () => {
  it('names each side Yours or Theirs, wherever the setting puts it (DESIGN.md D1 A)', () => {
    // The position is in the arrow and its key, the word is the side's role.
    expect(sideActions('ours')).toEqual({ name: 'Yours', take: 'Accept Yours', deny: 'Deny Yours', all: 'Accept All Yours' });
    expect(sideActions('theirs')).toEqual({ name: 'Theirs', take: 'Accept Theirs', deny: 'Deny Theirs', all: 'Accept All Theirs' });
    expect([MERGE_PANES.ours, MERGE_PANES.theirs]).toEqual(['Yours', 'Theirs']);
  });
});

/** @covers REQ-CNF-021 */
describe('UT-CNF-021 — one set of lens actions, not two', () => {
  it('stands down while the built-in draws its own', () => {
    // `merge-conflict.codeLens.enabled` defaults to `true`, verified in the shipped
    // extension, so standing down is the normal case rather than the exception.
    expect(shouldContributeLenses({ codeLensEnabled: true })).toBe(false);
  });

  it('contributes when the built-in\'s lenses are off', () => {
    // The control: without this the function could be returning false always, and REQ-CNF-020
    // would be silently unimplemented.
    expect(shouldContributeLenses({ codeLensEnabled: false })).toBe(true);
  });

  it('decides from the setting alone', () => {
    // REQ-ARC-003 forbids behaviour that changes with which extensions are installed, and
    // the build gate rejects `getExtension` outright. Both requirements hold at once only
    // because `merge-conflict` ships inside VS Code, so its presence is not a variable.
    expect(shouldContributeLenses.length).toBe(1);
    expect(BUILT_IN_CODE_LENS_SETTING).toBe('merge-conflict.codeLens.enabled');
  });

  it('offers the four actions REQ-CNF-020 names', () => {
    expect(LENS_ACTIONS.map((action) => action.title)).toEqual([
      'Accept Yours', 'Accept Theirs', 'Accept Both', 'Open in Merge View',
    ]);
  });
});


describe('UT-CNF-040 — the side columns are marked for the lines in view only', async () => {
  const { sideMarks, wordMarks, touches } = await import('../src/webview/merge-marks.ts');
  const { Text } = await import('@codemirror/state');
  const size = 100_000;
  const doc = Text.of(Array.from({ length: size }, (_, i) => `line ${i}`));
  // Every other line changed by one word, one block each: the worst case for a keystroke.
  const chunks = Array.from({ length: size / 2 }, (_, i) => ({ kind: 'replace', a: [2 * i, 2 * i + 1], b: [2 * i, 2 * i + 1] }));
  const against = Array.from({ length: size }, (_, i) => `lime ${i}`);

  it('decorates only the viewport\'s lines, and all of them that changed', () => {
    const shown = sideMarks(doc, [500, 560], new Set([501]), chunks);
    expect(shown).toHaveLength(31); // 30 tinted lines and one conflict line in 60
    expect(shown.every((range) => range.from >= doc.line(501).from && range.from < doc.line(561).from)).toBe(true);
    expect(wordMarks(doc, [500, 560], chunks, against)).toHaveLength(30);
    // The control: over the whole file, every changed line is marked.
    expect(sideMarks(doc, [0, size], new Set(), chunks)).toHaveLength(size / 2);
  });

  it('counts a block that crosses the viewport\'s edge, and an empty one at its line', () => {
    expect(touches(0, 1000, [500, 560])).toBe(true);
    expect(touches(560, 600, [500, 560])).toBe(true); // an insertion point just below still draws
    expect(touches(600, 700, [500, 560])).toBe(false);
    expect(touches(499, 499, [500, 560])).toBe(false);
    expect(touches(500, 500, [500, 560])).toBe(true);
  });
});
