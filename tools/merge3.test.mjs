/**
 * The merge view's model (REQ-CNF-040, REQ-CNF-041, REQ-CNF-043): the three-way merge
 * of the index stages, and the take/deny decisions as the merged editor's own CodeMirror state —
 * the same module the page runs, driven here in Node, undo included.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { EditorState, EditorSelection, Transaction } from '@codemirror/state';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { history, undo, redo, undoDepth, redoDepth, isolateHistory } from '@codemirror/commands';
import { merge3 } from '../src/core/conflicts/merge3.ts';
import { parseConflicts, strayMarkerLines, markerSizesOf, conflictBlocksIn, mayHaveMarkers, looksBinary, markerShape, redoArgs } from '../src/core/conflicts/markers.ts';
import { strayMarkerDetail } from '../src/core/conflicts/merge-session.ts';
import { renderMessage } from '../src/core/l10n/render.ts';
import { mergeModel, resumeModel, conflictExtensions, decide, acceptAll, resolveAutomatically, remaining, boxes, savedText, setBox, blockChange, openBoxLines } from '../src/webview/merge-state.ts';

const BASE = 'a\nb\nc\nd\ne\nf\ng\n';
// ours changes b (one-sided) and e (conflict); theirs changes e (conflict) and g (one-sided).
const OURS = 'a\nB-ours\nc\nd\nE-ours\nf\ng\n';
const THEIRS = 'a\nb\nc\nd\nE-theirs\nf\nG-theirs\n';

/** git's own answers (`git merge-file -p`) for 300 random merges, written by tools/fixtures/merge3-oracle.mjs. */
const ORACLE = JSON.parse(readFileSync(new URL('./fixtures/merge3-oracle.json', import.meta.url), 'utf8'));

/** A merged editor's state, as the page builds it; `run` applies a spec the way the page dispatches it; `ms` sets the
 * transaction's clock (`Transaction.time`), which CodeMirror's history groups by. */
function open(base, ours, theirs, resume, markerSize) {
  const model = resume === undefined ? mergeModel({ base, ours, theirs }) : resumeModel({ base, ours, theirs }, resume, undefined, markerSize);
  let state = EditorState.create({ doc: model.text, extensions: [history(), conflictExtensions(model)] });
  return {
    model,
    get state() { return state; },
    get text() { return state.sliceDoc(); },
    run(spec, ms) { if (spec) state = state.update(ms === undefined ? spec : { ...spec, annotations: [].concat(spec.annotations ?? [], Transaction.time.of(ms)) }).state; },
    decide(n, side, decision) { this.run(decide(state, model.infos, n, side, decision)); },
    type(from, to, insert, ms) { state = state.update({ changes: { from, to, insert }, userEvent: 'input.type', ...(ms === undefined ? {} : { annotations: Transaction.time.of(ms) }) }).state; },
    undo() { return undo({ state, dispatch: (transaction) => { state = transaction.state; } }); },
  };
}

/** @covers REQ-CNF-040 */
describe('UT-CNF-040 — the merged text opens already merged, from the three stages', () => {
  it('takes one-sided changes and leaves each real conflict as one conflict', () => {
    const segments = merge3(BASE.split('\n'), OURS.split('\n'), THEIRS.split('\n'));
    expect(segments.map((segment) => segment.kind)).toEqual(['same', 'ours', 'same', 'conflict', 'same', 'theirs', 'same']);
    const merge = open(BASE, OURS, THEIRS);
    expect(remaining(merge.state)).toBe(1);
    // Unresolved, the conflict keeps the base text; the one-sided changes are in.
    expect(merge.text).toBe('a\nB-ours\nc\nd\ne\nf\nG-theirs\n');
    expect(merge.text).not.toMatch(/^(<<<<<<<|=======|>>>>>>>)/m);
  });

  it('opens only text: a stage with a NUL byte, or bytes UTF-8 decoding replaced, is refused', () => {
    expect(looksBinary('a\nb\r\n\u00e9\u4e2d\n')).toBe(false);
    expect(looksBinary('')).toBe(false);
    expect(looksBinary('PNG\0\x1a')).toBe(true);
    // What `Buffer.toString('utf8')` makes of a byte that is not UTF-8.
    expect(looksBinary(Buffer.from([0x61, 0xff, 0x62]).toString('utf8'))).toBe(true);
  });

  it('merges a change made identically on both sides by itself', () => {
    expect(merge3(['a', 'b'], ['a', 'X'], ['a', 'X']).map((segment) => segment.kind)).toEqual(['same', 'both']);
  });

  it('agrees with git merge-file on 300 random three-way merges (the oracle)', () => {
    let clean = 0;
    let conflicted = 0;
    ORACLE.forEach(({ base, ours, theirs, git }, round) => {
      const conflicts = (git.match(/^<<<<<<< /gm) ?? []).length;
      const merge = open(base, ours, theirs);
      // git may split what this joins (it refines a conflict into smaller ones), never the reverse:
      // a merge git finds clean, this must find clean, with the same text.
      if (conflicts === 0) {
        clean += 1;
        expect(remaining(merge.state), `round ${round}`).toBe(0);
        expect(merge.text, `round ${round}`).toBe(git);
      } else {
        conflicted += 1;
        expect(remaining(merge.state), `round ${round}`).toBeGreaterThan(0);
      }
    });
    // The control: both outcomes occur often enough for the comparison to mean something.
    expect(clean).toBeGreaterThan(30);
    expect(conflicted).toBeGreaterThan(30);
  });
});

/** @covers REQ-CNF-041 */
describe('UT-CNF-041 — a conflict is resolved when both sides are decided', () => {
  const fresh = () => open(BASE, OURS, THEIRS);

  it('take one side: the box records it, the text and the count stay', () => {
    const merge = fresh();
    merge.decide(0, 'theirs', 'take');
    expect(remaining(merge.state)).toBe(1);
    expect(merge.state.field(boxes)[0]).toMatchObject({ theirs: 'take', ours: null, order: ['theirs'], resolved: false });
    expect(merge.text).toBe('a\nB-ours\nc\nd\ne\nf\nG-theirs\n');
  });

  it('take both: resolved, in the order taken', () => {
    const merge = fresh();
    merge.decide(0, 'theirs', 'take');
    merge.decide(0, 'ours', 'take');
    expect(remaining(merge.state)).toBe(0);
    expect(merge.text).toBe('a\nB-ours\nc\nd\nE-theirs\nE-ours\nf\nG-theirs\n');
  });

  it('take one, deny the other: resolved with that side', () => {
    const merge = fresh();
    merge.decide(0, 'ours', 'take');
    merge.decide(0, 'theirs', 'deny');
    expect(merge.text).toBe('a\nB-ours\nc\nd\nE-ours\nf\nG-theirs\n');
  });

  it('deny both: resolved to nothing, the line gone with it', () => {
    const merge = fresh();
    merge.decide(0, 'ours', 'deny');
    merge.decide(0, 'theirs', 'deny');
    expect(remaining(merge.state)).toBe(0);
    expect(merge.text).toBe('a\nB-ours\nc\nd\nf\nG-theirs\n');
  });

  it('a take arrow outside the conflicts puts its block in on lines of its own, past a last line with no final newline too', () => {
    // After a last line with no final newline the block is not joined onto it ("c" + "a2" must not give "ca2\n").
    const take = (text, fromLine, toLine, lines) => {
      const state = EditorState.create({ doc: text });
      return state.update({ changes: blockChange(state.doc, '\n', fromLine, toLine, lines) }).state.sliceDoc();
    };
    expect(take('c', 1, 1, ['a2'])).toBe('c\na2');
    expect(take('a\nb', 2, 2, ['x', 'y'])).toBe('a\nb\nx\ny');
    // The controls: with a final newline, at the start, in the middle, a replacement and a deletion, as before.
    expect(take('c\n', 1, 1, ['a2'])).toBe('c\na2\n');
    expect(take('', 0, 0, ['a2'])).toBe('a2\n');
    expect(take('a\nb\n', 0, 0, ['x'])).toBe('x\na\nb\n');
    expect(take('a\nb\nc\n', 1, 2, ['X', 'Y'])).toBe('a\nX\nY\nc\n');
    expect(take('a\nb\nc\n', 1, 2, [])).toBe('a\nc\n');
    const crlf = EditorState.create({ doc: 'a\r\nb', extensions: EditorState.lineSeparator.of('\r\n') });
    expect(crlf.update({ changes: blockChange(crlf.doc, '\r\n', 2, 2, ['x']) }).state.sliceDoc()).toBe('a\r\nb\r\nx');
  });

  it('a take arrow deleting the last lines of a text with no final newline leaves no final newline', () => {
    const take = (text, fromLine, toLine) => {
      const state = EditorState.create({ doc: text });
      return state.update({ changes: blockChange(state.doc, '\n', fromLine, toLine, []) }).state.sliceDoc();
    };
    // Before: "a\n" and "a\nb\n", a line break left behind.
    expect(take('a\nb', 1, 2)).toBe('a');
    expect(take('a\nb\nc', 2, 3)).toBe('a\nb');
    // The controls: with a final newline, every line, and lines in the middle, as before.
    expect(take('a\nb\n', 1, 2)).toBe('a\n');
    expect(take('a\nb', 0, 2)).toBe('');
    expect(take('a\nb\nc', 1, 2)).toBe('a\nc');
  });

  it('a conflict past the last line covers the place after every line, so no plain take arrow is offered there', () => {
    // `openBoxLines` feeds `inOpenBox`: Yours' line "O" goes in at merged line 1, which the box past the end holds.
    const past = open('a', 'a\nO', 'a\nT');
    expect(past.state.field(boxes)[0].past).toBe(true);
    expect(openBoxLines(past.state)).toEqual([[1, 1]]); // before: [[0, 0]], the line "a"
    // The controls: after an empty last line, and over a line.
    expect(openBoxLines(open('a\n', 'a\nO\n', 'a\nT\n').state)).toEqual([[1, 1]]);
    expect(openBoxLines(open('a\nx\n', 'a\nO\n', 'a\nT\n').state)).toEqual([[1, 2]]);
  });

  it('refuses typing inside an open conflict, and allows it outside and once resolved', () => {
    const merge = fresh();
    const { from, to } = merge.state.field(boxes)[0];
    merge.type(from, to, 'TYPED');
    expect(merge.text).toBe('a\nB-ours\nc\nd\ne\nf\nG-theirs\n');
    // The control: the same edit at the first line goes through.
    merge.type(0, 1, 'A');
    expect(merge.text.startsWith('A\n')).toBe(true);
    merge.decide(0, 'ours', 'take');
    merge.decide(0, 'theirs', 'deny');
    const resolved = merge.state.field(boxes)[0];
    merge.type(resolved.from, resolved.to, 'TYPED');
    expect(merge.text).toContain('\nTYPED\n');
  });

  it('undoes typing that ran up to an open conflict, as E2E-CNF-041 found it did not', () => {
    const merge = fresh();
    const before = merge.text;
    const box = merge.state.field(boxes)[0];
    // Select-all and type: the guard keeps the box, the rest is replaced.
    merge.type(0, merge.state.doc.length, 'X');
    expect(merge.text).not.toBe(before);
    expect(merge.state.field(boxes)[0].resolved).toBe(false);
    expect(merge.undo()).toBe(true);
    expect(merge.text).toBe(before);
    expect(merge.state.field(boxes)[0]).toMatchObject({ from: box.from, to: box.to });
  });

  it('a later decision on a side replaces the earlier one, and undo restores text and decisions', () => {
    const merge = fresh();
    merge.decide(0, 'ours', 'take');
    merge.decide(0, 'ours', 'deny');
    expect(merge.state.field(boxes)[0]).toMatchObject({ ours: 'deny', order: [] });
    merge.decide(0, 'theirs', 'take');
    expect(merge.text).toContain('\nE-theirs\n');
    expect(merge.undo()).toBe(true);
    expect(merge.text).toBe('a\nB-ours\nc\nd\ne\nf\nG-theirs\n');
    expect(merge.state.field(boxes)[0]).toMatchObject({ ours: 'deny', theirs: null, resolved: false });
    merge.undo();
    expect(merge.state.field(boxes)[0]).toMatchObject({ ours: 'take', order: ['ours'] });
    merge.undo();
    expect(merge.state.field(boxes)[0]).toMatchObject({ ours: null, theirs: null, order: [] });
  });

  it('Accept All from one side resolves every open conflict from it, as one undo', () => {
    const merge = open('a\nb\nc\n', 'A1\nb\nC1\n', 'A2\nb\nC2\n');
    expect(remaining(merge.state)).toBe(2);
    merge.run(acceptAll(merge.state, merge.model.infos, 'theirs'));
    expect(merge.text).toBe('A2\nb\nC2\n');
    // Each resolved range is where its text landed, the lower one after the upper one's change.
    expect(merge.state.field(boxes).map((box) => merge.text.slice(box.from, box.to))).toEqual(['A2', 'C2']);
    merge.undo();
    expect(remaining(merge.state)).toBe(2);
    expect(merge.text).toBe('a\nb\nc\n');
  });

  // A box over one empty line is not a box over none, and a conflict after a last line with no final newline is
  // not placed onto that line (or, with CRLF, past the end of the document).
  it('takes a side over one blank base line, and after a last line with no final newline, LF and CRLF', () => {
    for (const [base, ours, theirs, yours, both, none, eol] of [
      ['a\n\nb\n', 'a\nX\nb\n', 'a\nY\nb\n', 'a\nX\nb\n', 'a\nX\nY\nb\n', 'a\nb\n', '\n'],
      ['a\nb', 'a\nb\nO', 'a\nb\nT', 'a\nb\nO', 'a\nb\nO\nT', 'a\nb', '\n'],
      ['a\r\nb', 'a\r\nb\r\nO', 'a\r\nb\r\nT', 'a\r\nb\r\nO', 'a\r\nb\r\nO\r\nT', 'a\r\nb', '\r\n'],
    ]) {
      const [o, t] = [ours, theirs].map((text) => text.split(eol).find((line) => !base.split(eol).includes(line)));
      for (const [decisions, want, range] of [
        [[['ours', 'take'], ['theirs', 'deny']], yours, o],
        [[['ours', 'take'], ['theirs', 'take']], both, `${o}${eol}${t}`],
        [[['ours', 'deny'], ['theirs', 'deny']], none, ''],
      ]) {
        const merge = open(base, ours, theirs);
        for (const [side, decision] of decisions) merge.decide(0, side, decision);
        expect(merge.text).toBe(want);
        // The resolved range is the text taken, where it landed.
        const box = merge.state.field(boxes)[0];
        expect(merge.state.sliceDoc(box.from, box.to)).toBe(range);
      }
    }
  });

  // A conflict with no base lines after an empty last line (the final newline's) has the same offset as one
  // before it, and must not be taken in before it.
  it('takes a side past an empty last line after it, as git merge-file --ours / --theirs does', () => {
    // [base, ours, theirs, and what git merge-file -p --ours / --theirs writes (git 2.56)]
    for (const [base, ours, theirs, yours, mine] of [
      ['a\nb\n', 'a\nb\nO\n', 'a\nb\nT\n', 'a\nb\nO\n', 'a\nb\nT\n'], // the control: the last line not empty
      ['a\n', 'a\n\nO\n', 'a\n\nT\n', 'a\n\nO\n', 'a\n\nT\n'],
      ['a\n', 'a\n\n', 'a\n\nT', 'a\n\n', 'a\n\nT'],
      ['', '\n', '\n0', '\n', '\n0'],
      ['a\r\n', 'a\r\n\r\nO\r\n', 'a\r\n\r\nT\r\n', 'a\r\n\r\nO\r\n', 'a\r\n\r\nT\r\n'],
    ]) {
      for (const [decisions, want] of [[[['ours', 'take'], ['theirs', 'deny']], yours], [[['theirs', 'take'], ['ours', 'deny']], mine]]) {
        const merge = open(base, ours, theirs);
        expect(merge.model.infos).toHaveLength(1);
        for (const [side, decision] of decisions) merge.decide(0, side, decision);
        expect(merge.text).toBe(want);
      }
    }
  });

  // A box over no lines must not move below text put in at its place, typed there or put back by Undo, or the
  // side taken lands below the lines it stood above.
  it('a conflict with no base lines stays above text put in at its place, by typing or by Undo', () => {
    const stages = ['h\nm\nn\nt\n', 'h\nO\nm\nn\nt\n', 'h\nT\nm\nn\nt\n'];
    const yours = (merge) => { merge.decide(0, 'ours', 'take'); merge.decide(0, 'theirs', 'deny'); return merge.text; };
    expect(yours(open(...stages))).toBe(stages[1]); // the control
    for (const [from, to] of [[2, 6], [0, 2], [0, 6]]) { // the lines below it, the line above it, both
      const merge = open(...stages);
      const before = merge.state.field(boxes);
      merge.type(from, to, '');
      merge.undo();
      expect(merge.text).toBe(stages[0]);
      expect(merge.state.field(boxes)).toEqual(before);
      expect(yours(merge)).toBe(stages[1]);
    }
    // Typing at the start of the line below it: the text is that line's, below the side taken.
    const typed = open(...stages);
    typed.type(2, 2, 'x');
    expect(yours(typed)).toBe('h\nO\nxm\nn\nt\n');
    // Undo of a decision below it leaves it where it was.
    const denied = open('\nx y\nc\n', 'head2\n\nx y1', 'head2\n0\n\nc\ntail1');
    const open0 = denied.state.field(boxes);
    denied.decide(1, 'theirs', 'deny');
    denied.decide(1, 'ours', 'deny');
    denied.undo();
    expect(denied.state.field(boxes)[0]).toEqual(open0[0]);
    // Two such boxes brought to one place (the line between deleted): each side lands in file order, decided either way.
    for (const order of [[0, 1], [1, 0]]) {
      const two = open('h\nm\nt\n', 'h\nO1\nm\nO2\nt\n', 'h\nT1\nm\nT2\nt\n');
      two.type(2, 4, '');
      for (const n of order) { two.decide(n, 'ours', 'take'); two.decide(n, 'theirs', 'deny'); }
      expect(two.text).toBe('h\nO1\nO2\nt\n');
    }
  });

  it('Resolve Automatically takes ours over whitespace and leaves an import conflict open', () => {
    const base = 'x\nimport a\ny\nkeep\n';
    const merge = open(base, 'x  \nimport a\nimport b\ny\nkeep\n', 'x\t\nimport a\nimport c\ny\nkeep\n');
    expect(remaining(merge.state)).toBe(2);
    const { spec, count } = resolveAutomatically(merge.state, merge.model.infos);
    expect(count).toBe(1);
    merge.run(spec);
    expect(remaining(merge.state)).toBe(1);
  });
});

/** @covers REQ-CNF-043, REQ-CNF-047 */
describe('UT-CNF-043 — a stray conflict marker line is never staged, and a half-edited block is not resumed', () => {
  const stages = { base: 'scratch\none\ntwo\nfive\n', ours: 'scratch\nONE-O\ntwo\nFIVE-O\n', theirs: 'scratch\nONE-T\ntwo\nFIVE-T\n' };
  // The first block's `<<<<<<< HEAD` line deleted by hand, the second whole.
  const half = 'scratch\nONE-O\n=======\nONE-T\n>>>>>>> other\ntwo\n<<<<<<< HEAD\nFIVE-O\n=======\nFIVE-T\n>>>>>>> other\n';
  const underlined = (text) => ({ base: text + stages.base, ours: text + stages.ours, theirs: text + stages.theirs });

  it('names every line that starts like a marker of the file\'s size, then whitespace or the end, a half block\'s included', () => {
    expect(strayMarkerLines(half, stages)).toEqual([3, 5, 7, 9, 11]);
    expect(strayMarkerLines('a\r\n=======\r\nb\r\n', stages)).toEqual([2]);
    // Whitespace after the run as git's `diff --check` reads it (measured: `=======<tab>` and `======= =======` are
    // leftover markers to git 2.x), a lone CR as well.
    expect(strayMarkerLines('=======\t\n======= =======\n=======\rx\n', stages)).toEqual([1, 2, 3]);
    // Not markers at size 7 (the controls): a run of six or twelve, text right after the run, a resolved file.
    expect(strayMarkerLines('======\n============\n=======x\n<<<<<<<HEAD\nscratch\nONE-T\n', stages)).toEqual([]);
  });

  it('reads markers at the file\'s conflict-marker-size only, as git does', () => {
    const ten = '<<<<<<<<<< HEAD\nx\n||||||||||\n==========\n>>>>>>>>>> other\n=======\n';
    expect(strayMarkerLines(ten, stages, 10)).toEqual([1, 3, 4, 5]);
    expect(strayMarkerLines(ten, stages)).toEqual([6]);
    expect(strayMarkerLines('<<< HEAD\n===\n>>> other\n', stages, 3)).toEqual([1, 2, 3]);
    // `git check-attr -z conflict-marker-size -- f.txt g.txt 'sub dir/x'` on git 2.56, one size set.
    const listed = markerSizesOf('f.txt\0conflict-marker-size\0' + '10\0g.txt\0conflict-marker-size\0unspecified\0sub dir/x\0conflict-marker-size\0unspecified\0');
    expect([...listed]).toEqual([['f.txt', 10], ['g.txt', 7], ['sub dir/x', 7]]);
    expect([...markerSizesOf(null)]).toEqual([]);
    // Git is asked only for a text with a line that could open a block at some size.
    expect(['<<<<<<<<<< HEAD\n', 'a\n<<< x\n', 'a\n<<<<<<<\r\n'].map(mayHaveMarkers)).toEqual([true, true, true]);
    expect(['<div>\n', 'a << b\n', ''].map(mayHaveMarkers)).toEqual([false, false, false]);
  });

  // The width git writes, measured in a real merge per value (alpine/git images and the system git).
  it('reads conflict-marker-size as git does, and never throws on a huge one', () => {
    const values = ['1e1', '0x10', '+10', '010', '9', '1k', '-5', '0', '2147483648', '999999999999', '4294967306'];
    const sizeOf = (value) => markerSizesOf(`f\0conflict-marker-size\0${value}\0`).get('f');
    // git 2.49, 2.52, 2.56: a decimal from 1 to 2^31-1, anything else 7.
    expect(values.map(sizeOf)).toEqual([7, 7, 10, 10, 9, 7, 7, 7, 7, 7, 7]);
    // A legal size no line could hold: read at a cap, so `repeat` and the regular expressions do not throw.
    const huge = sizeOf('2147483647');
    expect(huge).toBeLessThan(2 ** 29);
    expect(() => parseConflicts('<<<<<<< a\n', huge)).not.toThrow();
    expect(() => strayMarkerLines('=======\n', { base: '', ours: '', theirs: '' }, huge)).not.toThrow();
  });

  // The guards read the widths git wrote from the file, not from the attribute, which
  // git 2.24 (atoi), merge-ort (the size before the merge) and a size past the cap each read differently.
  it('counts a file\'s blocks at the widths written in it', () => {
    const block = (width) => `${'<'.repeat(width)} HEAD\no\n${'='.repeat(width)}\nt\n${'>'.repeat(width)} x\n`;
    expect([7, 1, 10, 100000].map((width) => conflictBlocksIn(`a\n${block(width)}b\n${block(width)}`))).toEqual([2, 2, 2, 2]);
    expect(conflictBlocksIn('cat \\\n<< EOF\nx\nEOF\n')).toBe(0);
    expect(conflictBlocksIn(`${block(7)}<<<<<<<<<< not a block\n`)).toBe(1);
    expect(conflictBlocksIn('')).toBe(0);
  });

  // Five lines named, and the rest counted, so a long list does not read as whole; no "It is not staged." beside the
  // Stage Anyway button.
  it('names the stray lines in the question, the first five and "N more"', () => {
    const en = (lines) => renderMessage(strayMarkerDetail(lines, 'README.md'), (pattern) => pattern, 'en');
    expect(en([2])).toBe('Line 2 of README.md starts with a conflict marker.');
    expect(en([3, 5, 7])).toBe('Lines 3, 5, and 7 of README.md start with a conflict marker.');
    expect(en([3, 5, 7, 9, 11])).toBe('Lines 3, 5, 7, 9, and 11 of README.md start with a conflict marker.');
    expect(en([3, 5, 7, 9, 11, 13, 15])).toBe('Lines 3, 5, 7, 9, 11, and 2 more of README.md start with a conflict marker.');
  });

  it('counts a marker-like line the merge can bring as content: base, plus what each side added', () => {
    expect(strayMarkerLines('Title\n=======\n\nscratch\nONE-T\ntwo\nFIVE-T\n', underlined('Title\n=======\n\n'))).toEqual([]);
    // One copy more than the stages bring is stray, the later one named.
    expect(strayMarkerLines('Title\n=======\n=======\n', underlined('Title\n=======\n'))).toEqual([3]);
    // With no stage that has it, a stray marker line.
    expect(strayMarkerLines('Title\n=======\n', stages)).toEqual([2]);
    // Each side added a section with its own underline: both are the merge's.
    const added = { base: 'x\n', ours: 'A\n=======\nx\n', theirs: 'x\nB\n=======\n' };
    expect(strayMarkerLines('A\n=======\nx\nB\n=======\n', added)).toEqual([]);
    expect(strayMarkerLines('A\n=======\nx\nB\n=======\n=======\n', added)).toEqual([6]);
  });

  it('does not resume a file whose block lost its <<<<<<< line, and still resumes a whole partial Save, an underline and a typed one of another size', () => {
    expect(resumeModel(stages, half)).toBeNull();
    const partial = 'scratch\nONE-T\ntwo\n<<<<<<< Yours\nFIVE-O\n=======\nFIVE-T\n>>>>>>> Theirs\n';
    expect(resumeModel(stages, partial)?.text).toBe('scratch\nONE-T\ntwo\nfive\n');
    expect(resumeModel(underlined('T\n=======\n'), 'T\n=======\n' + partial)?.text).toBe('T\n=======\nscratch\nONE-T\ntwo\nfive\n');
    // A 12-character underline the user typed (no stage has it) is not a marker at size 7: the Save resumes.
    expect(resumeModel(stages, 'T\n============\n' + partial)?.text).toBe('T\n============\nscratch\nONE-T\ntwo\nfive\n');
  });
});

/** @covers REQ-CNF-043 */
describe('UT-CNF-043 — Save keeps an open conflict\'s base text and never writes markers', () => {
  it('counts what Save and Stage would refuse over, and writes no marker in any state', () => {
    const merge = open('a\nb\nc\n', 'A1\nb\nC1\n', 'A2\nb\nC2\n');
    expect(remaining(merge.state)).toBe(2);
    expect(merge.text).toBe('a\nb\nc\n');
    merge.decide(0, 'ours', 'take');
    merge.decide(0, 'theirs', 'deny');
    expect(remaining(merge.state)).toBe(1);
    expect(merge.text).toBe('A1\nb\nc\n');
    expect(merge.text).not.toMatch(/<<<<<<<|>>>>>>>/);
  });

  it('keeps the file\'s final newline and CRLF endings through a resolution', () => {
    const merge = open('a\r\nb\r\n', 'A1\r\nb\r\n', 'A2\r\nb\r\n');
    merge.decide(0, 'theirs', 'take');
    merge.decide(0, 'ours', 'deny');
    expect(merge.text).toBe('A2\r\nb\r\n');
    // The control: CodeMirror's own join is \n; only the editor's separator gives \r\n back.
    expect(merge.state.doc.toString()).toBe('A2\nb\n');
  });

  // The boxes were placed in characters counting \r\n as two, CodeMirror
  // counts one per line break, so a conflict below line 1 resolved over the wrong text.
  for (const [label, base, ours, theirs, want] of [
    ['on line 2', 'l1\r\nbase\r\nl3\r\n', 'l1\r\nmain\r\nl3\r\n', 'l1\r\nside\r\nl3\r\n', 'l1\r\nside\r\nl3\r\n'],
    ['on line 4', 'l1\r\nl2\r\nl3\r\nbase\r\nl5\r\n', 'l1\r\nl2\r\nl3\r\nmain\r\nl5\r\n', 'l1\r\nl2\r\nl3\r\nside\r\nl5\r\n', 'l1\r\nl2\r\nl3\r\nside\r\nl5\r\n'],
  ]) {
    it(`resolves a CRLF conflict ${label} over its own text, nothing else`, () => {
      const merge = open(base, ours, theirs);
      const [box] = merge.state.field(boxes);
      expect(merge.state.sliceDoc(box.from, box.to)).toBe('base');
      merge.decide(0, 'theirs', 'take');
      merge.decide(0, 'ours', 'deny');
      expect(merge.text).toBe(want);
    });
  }

  it('resolves two CRLF conflicts in one file, each over its own text, and deny-both drops each', () => {
    const base = 'h\r\nx1\r\nm\r\nx2\r\nt\r\n';
    const merge = open(base, 'h\r\nO1\r\nm\r\nO2\r\nt\r\n', 'h\r\nT1\r\nm\r\nT2\r\nt\r\n');
    expect(merge.state.field(boxes).map((box) => merge.state.sliceDoc(box.from, box.to))).toEqual(['x1', 'x2']);
    merge.decide(1, 'ours', 'take');
    merge.decide(1, 'theirs', 'deny');
    merge.decide(0, 'ours', 'deny');
    merge.decide(0, 'theirs', 'deny');
    expect(merge.text).toBe('h\r\nm\r\nO2\r\nt\r\n');
    expect(remaining(merge.state)).toBe(0);
  });
});

/** @covers REQ-CNF-047 */
describe('UT-CNF-047 — Save writes the open conflicts as markers, and the view resumes from that file', () => {
  const LABELS = { ours: 'Yours', theirs: 'Theirs', base: 'Base' };
  const B = 'h\nx1\nm\nx2\nt\n';
  const O = 'h\nO1\nm\nO2\nt\n';
  const T = 'h\nT1\nm\nT2\nt\n';
  const saved = (merge, diff3 = false) => savedText(merge.state, merge.model.infos, LABELS, diff3);

  it('a file is the conflict git wrote when it matches the same merge redone, whatever the labels and line endings', () => {
    const git = '<<<<<<< HEAD\nO1\n||||||| 966cad0\nx1\n=======\nT1\n>>>>>>> other\n';
    const redone = '<<<<<<< /tmp/m/ours\r\nO1\r\n||||||| /tmp/m/base\r\nx1\r\n=======\r\nT1\r\n>>>>>>> /tmp/m/theirs\r\n';
    expect(markerShape(git)).toBe('<<<<<<<\nO1\n|||||||\nx1\n=======\nT1\n>>>>>>>\n');
    expect(markerShape(redone)).toBe(markerShape(git));
    // An edit inside the block, and a content line that only looks like a marker, still differ.
    expect(markerShape(git.replace('O1', 'O1 edited'))).not.toBe(markerShape(git));
    expect(markerShape('=========\n<<<<<<<<\n')).toBe('=========\n<<<<<<<<\n');
  });

  it('at the file\'s conflict-marker-size: git\'s 9-character markers and the merge redone at that size compare equal', () => {
    // Measured on git 2.56 with `f conflict-marker-size=9`: `git merge` writes 9-character markers, `git merge-file -p`
    // writes 7 unless given `--marker-size=9`. Read at 7, git's own untouched file looked edited.
    const git = 'a\n<<<<<<<<< HEAD\nO\n=========\nT\n>>>>>>>>> other\nc\n';
    const redone = 'a\n<<<<<<<<< /tmp/m/ours\nO\n=========\nT\n>>>>>>>>> /tmp/m/theirs\nc\n';
    expect(markerShape(git, 9)).toBe('a\n<<<<<<<<<\nO\n=========\nT\n>>>>>>>>>\nc\n');
    expect(markerShape(redone, 9)).toBe(markerShape(git, 9));
    // At 9, a 7-character line is content, as git reads it.
    expect(markerShape('<<<<<<< x\n', 9)).toBe('<<<<<<< x\n');
    expect(redoArgs('diff3', 9, ['o', 'b', 't'])).toEqual(['merge-file', '-p', '--diff3', '--marker-size=9', '--', 'o', 'b', 't']);
    expect(redoArgs('zdiff3', 7, ['o', 'b', 't'])).toEqual(['merge-file', '-p', '--zdiff3', '--', 'o', 'b', 't']);
    expect(redoArgs(undefined, 7, ['o', 'b', 't'])).toEqual(['merge-file', '-p', '--', 'o', 'b', 't']);
  });

  it('at the file\'s conflict-marker-size: Save writes markers of that size, and the view resumes from them', () => {
    // Measured on git 2.56 with `f.txt conflict-marker-size=10`: `git merge` writes 10-character markers, and reads
    // only those; a 7-character block written into such a file is content to git and to the view's stray check.
    const git = 'h\n<<<<<<<<<< HEAD\nO1\n==========\nT1\n>>>>>>>>>> other\nm\n<<<<<<<<<< HEAD\nO2\n==========\nT2\n>>>>>>>>>> other\nt\n';
    expect(parseConflicts(git, 10).map((chunk) => [chunk.ours, chunk.theirs, chunk.oursLabel])).toEqual([[['O1'], ['T1'], 'HEAD'], [['O2'], ['T2'], 'HEAD']]);
    expect(parseConflicts(git)).toEqual([]);
    expect(parseConflicts('<<<<<<< a\nO\n=======\nT\n>>>>>>> b\n', 10)).toEqual([]);
    const untouched = open(B, O, T, git, 10);
    expect(remaining(untouched.state)).toBe(2);
    const merge = open(B, O, T);
    merge.decide(0, 'ours', 'take');
    merge.decide(0, 'theirs', 'deny');
    const file = savedText(merge.state, merge.model.infos, LABELS, true, 10);
    expect(file).toBe('h\nO1\nm\n<<<<<<<<<< Yours\nO2\n|||||||||| Base\nx2\n==========\nT2\n>>>>>>>>>> Theirs\nt\n');
    const again = open(B, O, T, file, 10);
    expect(again.text).toBe(merge.text);
    expect(remaining(again.state)).toBe(1);
    // Read at 7, the size-10 save has no block: not resumed, the view asks.
    expect(resumeModel({ base: B, ours: O, theirs: T }, file)).toBeNull();
  });

  it('writes a decided conflict as decided and an open one as git\'s markers', () => {
    const merge = open(B, O, T);
    merge.decide(0, 'ours', 'take');
    merge.decide(0, 'theirs', 'deny');
    expect(saved(merge)).toBe('h\nO1\nm\n<<<<<<< Yours\nO2\n=======\nT2\n>>>>>>> Theirs\nt\n');
    expect(saved(merge, true)).toBe('h\nO1\nm\n<<<<<<< Yours\nO2\n||||||| Base\nx2\n=======\nT2\n>>>>>>> Theirs\nt\n');
    // The control: with none open it is the text as it stands.
    merge.decide(1, 'theirs', 'take');
    merge.decide(1, 'ours', 'deny');
    expect(saved(merge)).toBe(merge.text);
  });

  for (const diff3 of [false, true]) {
    it(`resumes: the decided conflict stays decided, the open one is open over its base text, typing kept (${diff3 ? 'diff3' : 'merge'} style)`, () => {
      const merge = open(B, O, T);
      merge.decide(0, 'ours', 'take');
      merge.decide(0, 'theirs', 'deny');
      merge.type(0, 1, 'H');
      const again = open(B, O, T, saved(merge, diff3));
      expect(again.text).toBe(merge.text);
      expect(remaining(again.state)).toBe(1);
      expect(again.state.field(boxes).map((box) => [box.n, again.state.sliceDoc(box.from, box.to)])).toEqual([[1, 'x2']]);
      // Deciding the open one there ends where deciding it here does.
      for (const each of [merge, again]) {
        each.decide(1, 'theirs', 'take');
        each.decide(1, 'ours', 'deny');
      }
      expect(again.text).toBe('H\nO1\nm\nT2\nt\n');
      expect(again.text).toBe(merge.text);
    });
  }

  it('resumes a file with nothing decided yet, a conflict with no base lines, and CRLF', () => {
    for (const [base, ours, theirs] of [[B, O, T], ['a\nz\n', 'a\nA1\nz\n', 'a\nA2\nz\n'], ['h\r\nx1\r\nt\r\n', 'h\r\nO1\r\nt\r\n', 'h\r\nT1\r\nt\r\n']]) {
      const merge = open(base, ours, theirs);
      const file = saved(merge);
      const again = open(base, ours, theirs, file);
      expect(again.text).toBe(merge.text);
      expect(again.state.field(boxes)).toEqual(merge.state.field(boxes));
      expect(savedText(again.state, again.model.infos, LABELS, false)).toBe(file);
    }
  });

  // Save writes every block on lines of its own, and the box's own line count.
  /** Save, reopen from the file, Save again: the same text, boxes and file, and one marker block per open box. */
  const roundTrip = (merge, [base, ours, theirs]) => {
    const file = saved(merge);
    expect(parseConflicts(file.split(/\r?\n/).join('\n'))).toHaveLength(remaining(merge.state));
    const again = open(base, ours, theirs, file);
    expect(again.text).toBe(merge.text);
    // Where each open box is; a half decision is not in the file.
    const where = (state) => state.field(boxes).filter((box) => !box.resolved).map(({ n, from, to, lines }) => [n, from, to, lines]);
    expect(where(again.state)).toEqual(where(merge.state));
    expect(saved(again)).toBe(file);
    return { file, again };
  };

  it('a conflict over one blank base line gains no line from Save and reopen, however often', () => {
    const stages = ['a\n\nb\nc\nd\ne\n', 'a\nX\nb\nc\nD1\ne\n', 'a\nY\nb\nc\nD2\ne\n'];
    let merge = open(...stages);
    merge.decide(1, 'theirs', 'take');
    merge.decide(1, 'ours', 'deny');
    const first = saved(merge);
    expect(first).toBe('a\n<<<<<<< Yours\nX\n=======\nY\n>>>>>>> Theirs\nb\nc\nD2\ne\n');
    for (let cycle = 0; cycle < 3; cycle++) merge = roundTrip(merge, stages).again;
    expect(saved(merge)).toBe(first);
    merge.decide(0, 'ours', 'take');
    merge.decide(0, 'theirs', 'deny');
    expect(merge.text).toBe('a\nX\nb\nc\nD2\ne\n');
  });

  it('blank lines, final newlines and none, add/add, LF and CRLF all resume as they were saved', () => {
    for (const stages of [
      ['a\n\nb\n', 'a\nX\nb\n', 'a\nY\nb\n'], // one blank base line
      ['a\r\n\r\nb\r\n', 'a\r\nX\r\nb\r\n', 'a\r\nY\r\nb\r\n'],
      ['', 'O', 'T'], // add/add, no final newline
      ['', 'O\n', 'T\n'],
      ['a\nb\n', 'a\nb\nO', 'a\nb\nT'], // the final newline is the conflict
      ['a\nb', 'a\nb\nO', 'a\nb\nT'], // after a last line with no final newline
      ['a\r\nb', 'a\r\nb\r\nO', 'a\r\nb\r\nT'],
      ['a\n', 'a\n\nO\n', 'a\n\nT\n'], // past an empty last line
    ]) {
      const merge = open(...stages);
      const { again } = roundTrip(merge, stages);
      // Deciding there ends where deciding here does.
      for (const each of [merge, again]) { each.decide(0, 'ours', 'take'); each.decide(0, 'theirs', 'deny'); }
      expect(again.text).toBe(merge.text);
      expect(again.text).toBe(stages[1]);
    }
  });

  it('a conflict at the end of a file with no final newline is written on lines of its own', () => {
    const stages = ['a\nb\nc\nd', 'A1\nb\nc\nd\nO', 'A2\nb\nc\nd\nT'];
    const merge = open(...stages);
    merge.decide(0, 'theirs', 'take');
    merge.decide(0, 'ours', 'deny');
    const { file, again } = roundTrip(merge, stages);
    expect(file).toBe('A2\nb\nc\nd\n<<<<<<< Yours\nO\n=======\nT\n>>>>>>> Theirs');
    again.decide(1, 'ours', 'take');
    again.decide(1, 'theirs', 'deny');
    expect(again.text).toBe('A2\nb\nc\nd\nO');
  });

  it('text that came to share a line with an open box keeps a line of its own, and nothing is lost', () => {
    const stages = ['h\nx\nkeep me\nm\ny\nt\n', 'h\nO1\nkeep me\nm\nO2\nt\n', 'h\nT1\nkeep me\nm\nT2\nt\n'];
    for (const [edit, file, taken] of [
      [(box) => [box.to, box.to + 1, ''], 'keep me', 'h\nO1\nkeep me\nm\nT2\nt\n'], // Delete at the box's end
      [(box) => [box.to, box.to, ' // note'], ' // note\nkeep me', 'h\nO1\n // note\nkeep me\nm\nT2\nt\n'],
      [(box) => [box.from, box.from, 'note '], null, 'h\nnote \nO1\nkeep me\nm\nT2\nt\n'],
      [(box) => [box.from - 1, box.from, ''], null, 'h\nO1\nkeep me\nm\nT2\nt\n'], // Backspace at its start
    ]) {
      const merge = open(...stages);
      merge.decide(1, 'theirs', 'take');
      merge.decide(1, 'ours', 'deny');
      merge.type(...edit(merge.state.field(boxes)[0]));
      const text = saved(merge);
      expect(parseConflicts(text)).toHaveLength(1);
      // Every marker a line of its own.
      expect(text.split('\n').filter((line) => /^(<{7}|={7}|>{7})/.test(line))).toEqual(['<<<<<<< Yours', '=======', '>>>>>>> Theirs']);
      if (file) expect(text).toContain(`>>>>>>> Theirs\n${file}`);
      const again = open(...stages, text);
      expect(remaining(again.state)).toBe(1);
      again.decide(0, 'ours', 'take');
      again.decide(0, 'theirs', 'deny');
      expect(again.text).toBe(taken);
    }
  });

  it('two open boxes brought onto one line are written as two blocks on lines of their own', () => {
    const stages = ['h\nx\nm\ny\nt\n', 'h\nO1\nm\nO2\nt\n', 'h\nT1\nm\nT2\nt\n'];
    const merge = open(...stages);
    merge.type(4, 6, ''); // the line "m" deleted
    merge.type(3, 4, ''); // Backspace at the start of the lower box: "xy"
    expect(merge.text).toBe('h\nxy\nt\n');
    const file = saved(merge);
    expect(file).toBe('h\n<<<<<<< Yours\nO1\n=======\nT1\n>>>>>>> Theirs\n<<<<<<< Yours\nO2\n=======\nT2\n>>>>>>> Theirs\nt\n');
    // The join is the one thing not kept: each box over its own line again, as with text joined to a box.
    const again = open(...stages, file);
    expect(again.text).toBe('h\nx\ny\nt\n');
    expect(remaining(again.state)).toBe(2);
    expect(saved(again)).toBe(file);
    for (const n of [0, 1]) { again.decide(n, 'ours', 'take'); again.decide(n, 'theirs', 'deny'); }
    expect(again.text).toBe('h\nO1\nO2\nt\n');
    // Two boxes over no lines brought to one place: two blocks, both resumed there.
    const add = ['h\nm\nt\n', 'h\nO1\nm\nO2\nt\n', 'h\nT1\nm\nT2\nt\n'];
    const two = open(...add);
    two.type(2, 4, '');
    expect(roundTrip(two, add).file).toBe('h\n<<<<<<< Yours\nO1\n=======\nT1\n>>>>>>> Theirs\n<<<<<<< Yours\nO2\n=======\nT2\n>>>>>>> Theirs\nt\n');
  });

  it('a box\'s own empty line stays a line of its own: joining it or typing on it is refused', () => {
    const stages = ['h\n\nm\n\nt\n', 'h\nO1\nm\nO2\nt\n', 'h\nT1\nm\nT2\nt\n'];
    const merge = open(...stages);
    merge.type(3, 5, ''); // the line "m" deleted: the control, allowed
    expect(merge.text).toBe('h\n\n\nt\n');
    for (const [from, to, insert] of [[2, 3, ''], [3, 3, 'Z'], [2, 2, 'Z'], [1, 2, ''], [0, 5, '']]) {
      merge.type(from, to, insert); // Backspace or Delete across a box's line, typing on it, a selection over it
      expect(merge.text).toBe('h\n\n\nt\n');
    }
    merge.type(2, 2, 'new\n'); // a whole line put in before the box's line: allowed
    expect(merge.text).toBe('h\nnew\n\n\nt\n');
    const { again } = roundTrip(merge, stages);
    expect(remaining(again.state)).toBe(2);
    // A box over no lines that comes after a box's empty last line is not brought to that line.
    const tail = open('b\n\nc\n', 'b2\n0\nc\nx y1\n', 'b\n0\n\nc\ntail1\n');
    expect(tail.state.field(boxes).map(({ from, to, lines }) => [from, to, lines])).toEqual([[0, 2, 2], [5, 5, 0]]);
    tail.type(2, 5, '');
    expect(tail.text).toBe('b\n\nc\n');
  });

  it('a box over an empty last line stays on it when a conflict past the end takes its side at that place', () => {
    const stages = ['first\nsecond\n\nm', 'first\nsecond\nO1\nm\nOz', 'first\nsecond\nT1\nm\nTz'];
    const yours = (merge, order) => { for (const n of order) { merge.decide(n, 'ours', 'take'); merge.decide(n, 'theirs', 'deny'); } return merge.text; };
    const merge = open(...stages);
    merge.type(13, 15, ''); // the line "m" between the two conflicts deleted
    expect(merge.text).toBe('first\nsecond\n');
    const file = saved(merge);
    expect(file).toBe('first\nsecond\n<<<<<<< Yours\nO1\n=======\nT1\n>>>>>>> Theirs\n<<<<<<< Yours\nOz\n=======\nTz\n>>>>>>> Theirs');
    yours(merge, [1]); // the lower one first
    expect(merge.text).toBe('first\nsecond\n\nOz');
    // Before: the open box went to the end of "Oz" ([16,16]), every typed edit was refused, Save wrote its block below.
    expect(merge.state.field(boxes).map(({ from, to, resolved }) => [from, to, resolved])).toEqual([[13, 13, false], [14, 16, true]]);
    merge.type(2, 2, 'q');
    expect(merge.text).toBe('fiqrst\nsecond\n\nOz');
    expect(saved(merge)).toBe('fiqrst\nsecond\n<<<<<<< Yours\nO1\n=======\nT1\n>>>>>>> Theirs\nOz');
    expect(yours(merge, [0])).toBe('fiqrst\nsecond\nO1\nOz');
    // The controls: upper first, and Accept All, in the same state.
    expect(yours(open(...stages), [0, 1])).toBe('first\nsecond\nO1\nm\nOz');
    const both = open(...stages);
    both.type(13, 15, '');
    expect(yours(both, [0, 1])).toBe('first\nsecond\nO1\nOz');
    // The file Save wrote (or the same line deleted by hand in it), reopened: the lower one first gives the same.
    expect(yours(open(...stages, file), [1, 0])).toBe('first\nsecond\nO1\nOz');
  });

  it('a box off its own line (a state no edit should reach) does not lock the editor', () => {
    const merge = open('head\n\ntail\n', 'head\nO1\ntail\n', 'head\nT1\ntail\n');
    const [box] = merge.state.field(boxes);
    expect([box.from, box.to, box.lines]).toEqual([5, 5, 1]);
    merge.run({ effects: setBox.of({ ...box, from: 4, to: 4 }) }); // at the end of "head", off the box's own line
    merge.type(8, 8, 'q');
    expect(merge.text).toBe('head\n\ntaqil\n');
  });

  // A decision is defined by Save: the text Save writes now, with that box's
  // block replaced by the chosen lines, read back. `byHand` is that file resolved by hand, block by block in file order.
  const byHand = (file, eol, lists) => {
    const out = [];
    let block = -1;
    let inside = false;
    for (const line of file.split(eol)) {
      if (!inside && line.startsWith('<<<<<<< ')) { inside = true; block += 1; out.push(...(lists[block] ?? [])); continue; }
      if (inside) { if (line.startsWith('>>>>>>> ')) inside = false; continue; }
      out.push(line);
    }
    return out.join(eol);
  };
  const pick = (merge, n, key) => { const info = merge.model.infos[n]; return { ours: info.ours, theirs: info.theirs, both: [...info.ours, ...info.theirs], none: [] }[key]; };
  const settle = (merge, n, key) => {
    const steps = { ours: [['ours', 'take'], ['theirs', 'deny']], theirs: [['theirs', 'take'], ['ours', 'deny']], both: [['ours', 'take'], ['theirs', 'take']], none: [['ours', 'deny'], ['theirs', 'deny']] }[key];
    for (const [side, decision] of steps) merge.decide(n, side, decision);
    return merge.text;
  };

  it('two conflicts with no base lines at the end of a file with no final newline keep their order, reopened too', () => {
    for (const eol of ['\n', '\r\n']) {
      const stages = ['h\nm', 'h\nO1\nm\nO2', 'h\nT1\nm\nT2'].map((text) => text.replaceAll('\n', eol));
      const merge = open(...stages);
      merge.type(1, 3, ''); // the line "m" deleted with the line break before it
      const file = saved(merge);
      expect(file).toBe(['h', '<<<<<<< Yours', 'O1', '=======', 'T1', '>>>>>>> Theirs', '<<<<<<< Yours', 'O2', '=======', 'T2', '>>>>>>> Theirs'].join(eol));
      // Before: reopened, both boxes were past the end, and the upper one's side went in below the lower one's.
      const reopened = open(...stages, file);
      expect(reopened.state.field(boxes).map((box) => !!box.past)).toEqual([true, true]);
      settle(reopened, 1, 'ours');
      expect(saved(reopened)).toBe(['h', '<<<<<<< Yours', 'O1', '=======', 'T1', '>>>>>>> Theirs', 'O2'].join(eol));
      expect(settle(reopened, 0, 'ours')).toBe(['h', 'O1', 'O2'].join(eol));
      settle(merge, 1, 'ours');
      expect(settle(merge, 0, 'ours')).toBe(['h', 'O1', 'O2'].join(eol));
    }
  });

  it('a box over a blank line, one with no base lines and one over the last line, the lines between deleted, any order', () => {
    const stages = ['h\n\nm1\nm2\nlast', 'h\nO1\nm1\nO2\nm2', 'h\nT1\nm1\nT2\nm2\nT3'];
    const start = () => {
      const merge = open(...stages);
      merge.type(6, 9, ''); // "m2" and its line break, between conflicts 2 and 3
      merge.type(3, 6, ''); // "m1" and its line break, between conflicts 1 and 2
      expect(merge.text).toBe('h\n\nlast');
      return merge;
    };
    const file = saved(start());
    expect(byHand(file, '\n', [['O1'], ['O2'], []])).toBe('h\nO1\nO2');
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const merge = start();
      for (const n of order) settle(merge, n, 'ours');
      // Before: the order 3, 2, 1 gave "h\nO1O2\n".
      expect([order, merge.text]).toEqual([order, 'h\nO1\nO2']);
    }
    const all = start();
    all.run(acceptAll(all.state, all.model.infos, 'ours'));
    expect(all.text).toBe('h\nO1\nO2');
  });

  it('Accept All puts a side on a line of its own above a conflict over the last line whose side is empty', () => {
    for (const eol of ['\n', '\r\n']) {
      const stages = ['keep\nm1\nlast', 'keep\nO1\nm1', 'keep\nT1\nm1\nT2'].map((text) => text.replaceAll('\n', eol));
      const merge = open(...stages);
      merge.type(5, 8, ''); // the line "m1" between the two conflicts deleted
      // Before (on main too): "keepO1\n", the side joined onto the line above and a final newline gained.
      merge.run(acceptAll(merge.state, merge.model.infos, 'ours'));
      expect(merge.text).toBe(`keep${eol}O1`);
      // Every resolved box records the text it took.
      expect(merge.state.field(boxes).map((box) => merge.state.sliceDoc(box.from, box.to))).toEqual(['O1', '']);
    }
    // The control: one by one gives the same, in either order.
    const one = open('keep\nm1\nlast', 'keep\nO1\nm1', 'keep\nT1\nm1\nT2');
    one.type(5, 8, '');
    settle(one, 1, 'ours');
    expect(settle(one, 0, 'ours')).toBe('keep\nO1');
  });

  it('an empty text gains no blank first line, Accept All no final newline, a second box its own range', () => {
    // The first conflict covers all the text left and keeps neither side; the next one past the end then takes Yours.
    const empty = open('x1\nm1', 'O1\nm1\nO2', 'T1\nm1\nT2');
    empty.type(2, 5, '');
    expect(saved(empty)).toBe('<<<<<<< Yours\nO1\n=======\nT1\n>>>>>>> Theirs\n<<<<<<< Yours\nO2\n=======\nT2\n>>>>>>> Theirs');
    settle(empty, 0, 'none');
    expect(saved(empty)).toBe('<<<<<<< Yours\nO2\n=======\nT2\n>>>>>>> Theirs');
    expect(settle(empty, 1, 'ours')).toBe('O2');
    // A delete/modify conflict and one over the empty last line, Yours empty in both, the line between deleted:
    // Accept All Yours as the file resolved by hand ("h", not "h\n").
    const all = open('h\nx1\nm1\n', 'h\nm1', 'h\nT1\nm1\nT2\n');
    const [a, z] = all.state.field(boxes);
    all.type(a.to + 1, z.from, '');
    expect(all.text).toBe('h\nx1\n');
    const file = saved(all);
    all.run(acceptAll(all.state, all.model.infos, 'ours'));
    expect(all.text).toBe(byHand(file, '\n', [[], []]));
    expect(all.text).toBe('h');
    // Two conflicts with no base lines at one place, Accept All: each resolved box holds the side it took.
    const two = open('h\nm\nt', 'h\nO1\nm\nO2\nt', 'h\nT1\nm\nT2\nt');
    two.type(2, 4, '');
    two.run(acceptAll(two.state, two.model.infos, 'ours'));
    expect(two.text).toBe('h\nO1\nO2\nt');
    expect(two.state.field(boxes).map((box) => two.state.sliceDoc(box.from, box.to))).toEqual(['O1', 'O2']);
  });

  it('a decision changes the box\'s lines only, so the caret where Next conflict puts it stays in the conflict', () => {
    const stages = ['h\nx1\nx2\nm\ny\nt\n', 'h\nO1\nO1b\nm\nO2\nt\n', 'h\nT1\nm\nT2\nt\n'];
    // The caret where Next conflict puts it (the box's start), then Yours: it stays at the start of "O1".
    const merge = open(...stages);
    const [box] = merge.state.field(boxes);
    merge.run({ selection: EditorSelection.cursor(box.from) });
    settle(merge, 0, 'ours');
    expect(merge.state.selection.main.head).toBe(box.from); // before: 1, the end of "h", where typing then went
    merge.type(merge.state.selection.main.head, merge.state.selection.main.head, 'Q');
    expect(merge.text).toBe('h\nQO1\nO1b\nm\ny\nt\n');
    // A box over a blank line whose side starts with a blank line: the caret at the start of the line below stays on
    // that line, as the box's own lines go in above it (a change cut short at the shared line break
    // would leave the caret on the new line "O").
    const blank = open('\nc', '\nO\nc', 'T\nc');
    blank.run({ selection: EditorSelection.cursor(1) });
    settle(blank, 0, 'ours');
    expect([blank.text, blank.state.selection.main.head]).toEqual(['\nO\nc', 3]);
  });

  it('typing next to a box stays its own undo step when Accept All follows at once', () => {
    // A letter typed next to the box, then Accept All at once (inside CodeMirror's 500 ms group): one Undo
    // takes back Accept All alone. Typed at the end of the line above and at the start of the line below.
    for (const [at, typed] of [[1, 'hq\nx\nt\n'], [4, 'h\nx\nqt\n']]) {
      const one = open('h\nx\nt\n', 'h\nO\nt\n', 'h\nT\nt\n');
      one.type(at, at, 'q');
      expect(one.text).toBe(typed);
      one.run(acceptAll(one.state, one.model.infos, 'ours'));
      one.undo();
      expect(one.text).toBe(typed); // before: "h\nx\nt\n", the typing undone with it
    }
  });

  it('boxes with no kept line between them are decided as one change each, so a caret stays in its own', () => {
    // Two boxes brought together (the line between deleted), Accept All Theirs: the caret at the second's start stays
    // at the start of "T2" (before: 2, the first box's start, the two being one change).
    const two = open('h\nx\nm\ny\nt\n', 'h\nO1\nm\nO2\nt\n', 'h\nT1\nT1b\nm\nT2\nt\n');
    two.type(4, 6, '');
    expect(two.state.field(boxes).map((box) => [box.from, box.to])).toEqual([[2, 3], [4, 5]]);
    two.run({ selection: EditorSelection.cursor(4) });
    two.run(acceptAll(two.state, two.model.infos, 'theirs'));
    expect([two.text, two.state.selection.main.head]).toEqual(['h\nT1\nT1b\nT2\nt\n', 9]);
    // A box over no lines, a blank kept line, then a box: the box over no lines belongs to
    // the change above the blank line only, so that line's break stays out of both and the caret below it stays
    // (not 14, which a change [8,13] taking the kept blank line in gives).
    const gap = open('c0\n\nm00\nm01\n\n\nx\ny\nm20\n\nx\n\nt0\n', 'c0\n\nO\nP\nm00\nm01\nO\n\n\nm20\n\n\n\nt0\n', 'c0\n\nx\nT\nm00\nm01\nT\nU\n\nT\nm20\n\nT\n\nt0\n');
    gap.type(8, 12, '');
    expect(gap.state.field(boxes).map((box) => [box.from, box.to, box.lines])).toEqual([[4, 4, 0], [8, 8, 0], [9, 13, 3], [19, 20, 1]]);
    gap.run({ selection: EditorSelection.cursor(9) });
    const spec = acceptAll(gap.state, gap.model.infos, 'ours');
    const changes = [];
    gap.state.update(spec).changes.iterChanges((from, to, _a, _b, insert) => changes.push([from, to, insert.toString()]));
    expect(changes).toEqual([[4, 4, 'O\nP\n'], [8, 8, 'O\n'], [9, 13, ''], [19, 20, '']]);
    gap.run(spec);
    expect([gap.text, gap.state.selection.main.head]).toEqual(['c0\n\nO\nP\nm00\nO\n\n\nm20\n\n\n\nt0\n', 15]);
  });

  it('Accept All and Resolve Automatically are their own undo step, whatever was typed beside a box', () => {
    // A letter typed at once before Accept All or Resolve Automatically (inside CodeMirror's 500 ms group): one Undo
    // takes back the decision alone. Shapes the trimmed change cannot keep apart: the side taken is empty, so its
    // box's line goes and the line break next to the letter with it; the letter on the box's edge, which then gets a
    // line of its own; Resolve Automatically with the letter on the box's line.
    const cases = [
      ['h\nx\nt\n', 'h\nt\n', 'h\nT\nt\n', 4, 'all', 'h\nqt\n'],
      ['h\nx\nt\n', 'h\nO\nt\n', 'h\nT\nt\n', 2, 'all', 'h\nq\nO\nt\n'],
      ['h\nx\nt\n', 'h\nO\nt\n', 'h\nT\nt\n', 3, 'all', 'h\nO\nq\nt\n'],
      ['h\nx\nt\n', 'h\na  b\nt\n', 'h\na b\nt\n', 2, 'auto', 'h\nq\na  b\nt\n'],
      ['h\nx\nt\n', 'h\na  b\nt\n', 'h\na b\nt\n', 3, 'auto', 'h\na  b\nq\nt\n'],
    ];
    for (const [base, ours, theirs, at, how, after] of cases) {
      const one = open(base, ours, theirs);
      one.type(at, at, 'q');
      const typed = one.text;
      expect(typed).not.toBe(base);
      one.run(how === 'all' ? acceptAll(one.state, one.model.infos, 'ours') : resolveAutomatically(one.state, one.model.infos).spec);
      expect(one.text).toBe(after);
      one.undo();
      expect([at, how, one.text]).toEqual([at, how, typed]); // before: the base, the typing undone with the decision
      one.undo();
      expect(one.text).toBe(base);
    }
  });

  it('every resolving decision is its own undo step, typing before and after it kept apart', () => {
    // The clock set by hand: the letter 400 ms from the decision, inside CodeMirror's 500 ms group. Letters on the
    // box's edges (2, 3) and beside it (1, 4).
    for (const at of [1, 2, 3, 4]) {
      // Yours taken, a letter, Theirs denied 400 ms later: one Undo takes back the resolving decision alone.
      const single = open('h\nx\nt\n', 'h\nO\nt\n', 'h\nT\nt\n');
      single.run(decide(single.state, single.model.infos, 0, 'ours', 'take'), 1000);
      single.type(at, at, 'q', 5000);
      const typed = single.text;
      single.run(decide(single.state, single.model.infos, 0, 'theirs', 'deny'), 5400);
      single.undo();
      expect([at, single.text]).toEqual([at, typed]); // before (at 2, 3): "h\nx\nt\n", the letter undone with it
      // Accept All, then a letter 400 ms later: one Undo takes back the letter alone.
      const all = open('h\nx\nt\n', 'h\nO\nt\n', 'h\nT\nt\n');
      all.run(acceptAll(all.state, all.model.infos, 'ours'), 5000);
      all.type(at, at, 'q', 5400);
      all.undo();
      expect([at, all.text]).toEqual([at, 'h\nO\nt\n']); // before (at 2, 3): "h\nx\nt\n", Accept All undone with it
    }
  });

  it('decisions one by one keep no copy of the file alive (10 000 lines, 200 conflicts)', () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc');
    const base = []; const ours = []; const theirs = [];
    for (let i = 0; i < 10000; i++) {
      const line = `line ${i} ${'lorem ipsum dolor sit amet '.repeat(2)}`;
      base.push(line);
      if (i % 50 === 25) { ours.push(`${line} OURS`, `extra ours ${i}`); theirs.push(`${line} THEIRS`); } else { ours.push(line); theirs.push(line); }
    }
    const merge = open(`${base.join('\n')}\n`, `${ours.join('\n')}\n`, `${theirs.join('\n')}\n`);
    expect(merge.model.infos.length).toBe(200);
    const heap = () => { gc(); gc(); return process.memoryUsage().heapUsed / 1048576; };
    const before = heap();
    for (let n = 0; n < 200; n++) settle(merge, n, 'ours');
    expect(merge.text).toBe(`${ours.join('\n')}\n`);
    // Before: +125 MB (each decision's lines were slices of the whole new text); after about +1 MB. A wide bound.
    expect(heap() - before).toBeLessThan(40);
  }, 120_000); // synchronous and bounded: no time is asserted, only the runner's guard

  // An exhaustive probe, bounded and seeded: conflicts of chosen shapes, the text between neighbours
  // deleted in every way, then every order of decisions and every outcome per box. After every decision the text Save
  // writes, resolved by hand, is the first Save resolved by hand; the end text is too, whatever the order; a Save half-way,
  // reopened and finished, gives the same; Accept All is that file with every block its side; Undo gives the start.
  it('the oracle: decisions in every order and outcome equal the first Save resolved by hand (2 boxes all, 3 sampled)', () => {
    const shapes = {
      B: (n) => [[''], [`O${n}`], [`T${n}`]], X: (n) => [[`x${n}`], [`O${n}`], [`T${n}`]], XB: (n) => [[`x${n}`, ''], [`O${n}`], [`T${n}`]],
      BX: (n) => [['', `x${n}`], [`O${n}`], [`T${n}`]], BB: (n) => [['', ''], [`O${n}`], [`T${n}`]], Z: (n) => [[], [`O${n}`], [`T${n}`]],
      D: (n) => [[`x${n}`], [], [`T${n}`]], E: (n) => [[''], [], [`T${n}`, '']],
    };
    const names = Object.keys(shapes);
    let seed = 1735; // mulberry32: the same 3-box sample on every run, no clock, no timer (REQ-TST-023)
    const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    const combos = names.flatMap((a) => names.map((b) => [a, b]));
    for (let i = 0; i < 12; i++) combos.push([names[rnd(names.length)], names[rnd(names.length)], names[rnd(names.length)]]);
    const keys = ['ours', 'theirs', 'both', 'none'];
    const product = (n) => (n === 0 ? [[]] : product(n - 1).flatMap((head) => keys.map((key) => [...head, key])));
    const orders = (list) => (list.length <= 1 ? [list] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));
    const ways = ['keep', 'end..next', 'line after..next', 'end..before next'];
    const failures = [];
    let runs = 0;
    for (const combo of combos) {
      for (const eol of ['\n', '\r\n']) for (const head of [['h'], []]) for (const tail of [[], ['t']]) for (const fin of ['', eol]) {
        const lines = { base: [...head], ours: [...head], theirs: [...head] };
        combo.forEach((name, i) => {
          if (i > 0) for (const side of ['base', 'ours', 'theirs']) lines[side].push(`m${i}`);
          const [b, o, t] = shapes[name](i + 1);
          lines.base.push(...b); lines.ours.push(...o); lines.theirs.push(...t);
        });
        const stages = ['base', 'ours', 'theirs'].map((side) => { const all = [...lines[side], ...tail]; return all.length ? all.join(eol) + fin : ''; });
        if (mergeModel({ base: stages[0], ours: stages[1], theirs: stages[2] }).infos.length !== combo.length) continue;
        const cuts = combo.length === 2 ? ways.map((way) => [way]) : [[ways[rnd(4)], ways[rnd(4)]]];
        for (const cut of cuts) {
          const merge = open(...stages);
          let refused = false;
          for (let g = combo.length - 2; g >= 0 && !refused; g--) {
            if (cut[g] === 'keep') continue;
            const sorted = [...merge.state.field(boxes)].sort((a, b) => a.n - b.n);
            const [a, z] = [sorted[g], sorted[g + 1]];
            const from = cut[g] === 'line after..next' ? Math.min(z.from, a.to + 1) : a.to;
            const to = cut[g] === 'end..before next' ? Math.max(from, z.from - 1) : z.from;
            const before = merge.text;
            if (from < to) merge.run({ changes: { from, to }, userEvent: 'delete.selection' });
            refused = from === to || merge.text === before;
          }
          if (refused) continue;
          const start = merge.state;
          const file = saved(merge);
          const order0 = [...start.field(boxes)].sort((a, b) => a.from - b.from || a.n - b.n).map((box) => box.n);
          for (const side of ['ours', 'theirs']) {
            const all = start.update(acceptAll(start, merge.model.infos, side)).state.sliceDoc();
            const want = byHand(file, eol, order0.map((n) => pick(merge, n, side)));
            if (all !== want) failures.push({ stages, cut, side, all, want });
          }
          // Every outcome for two boxes; for three, every fourth (seeded), each in all six orders.
          for (const outcome of product(combo.length).filter(() => combo.length === 2 || rnd(4) === 0)) {
            const keyOf = (n) => outcome[order0.indexOf(n)];
            const want = byHand(file, eol, order0.map((n) => pick(merge, n, keyOf(n))));
            for (const order of orders(order0)) {
              runs += 1;
              const deep = runs % 5 === 0; // a reopen half-way and Undo on every fifth run (the full probe does all)
              let state = start;
              const step = (n) => {
                for (const [s, d] of { ours: [['ours', 'take'], ['theirs', 'deny']], theirs: [['theirs', 'take'], ['ours', 'deny']], both: [['ours', 'take'], ['theirs', 'take']], none: [['ours', 'deny'], ['theirs', 'deny']] }[keyOf(n)]) {
                  const spec = decide(state, merge.model.infos, n, s, d);
                  if (spec) state = state.update(spec, { annotations: isolateHistory.of('full') }).state;
                }
              };
              for (const [k, n] of order.entries()) {
                step(n);
                if (k === order.length - 1) break;
                const half = savedText(state, merge.model.infos, LABELS, false);
                const left = [...state.field(boxes)].filter((box) => !box.resolved).sort((a, b) => a.from - b.from || a.n - b.n).map((box) => box.n);
                const byNow = byHand(half, eol, left.map((m) => pick(merge, m, keyOf(m))));
                if (byNow !== want) failures.push({ stages, cut, outcome, order, after: k, half, byNow, want });
                if (!deep) continue;
                const reopened = open(...stages, half);
                for (const m of order.slice(k + 1)) settle(reopened, m, keyOf(m));
                if (reopened.text !== want) failures.push({ stages, cut, outcome, order, after: k, reopened: reopened.text, want });
              }
              if (state.sliceDoc() !== want) failures.push({ stages, cut, outcome, order, got: state.sliceDoc(), want });
              if (!deep) continue;
              let back = state;
              while (undoDepth(back) > undoDepth(start)) undo({ state: back, dispatch: (transaction) => { back = transaction.state; } });
              if (back.sliceDoc() !== start.sliceDoc() || JSON.stringify(back.field(boxes)) !== JSON.stringify(start.field(boxes))) failures.push({ stages, cut, outcome, order, undo: back.sliceDoc() });
            }
          }
        }
      }
    }
    expect(failures.slice(0, 3)).toEqual([]);
    expect(runs).toBeGreaterThan(80000);
  }, 120_000); // synchronous and bounded: no time is asserted, only the runner's guard

  it('round-trips seeded random merges: Save, reopen, the same text, boxes and file (bounded)', () => {
    let seed = 173; // mulberry32: the same 3 000 cases on every run, no clock, no timer (REQ-TST-023)
    const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    const words = ['a', 'b', 'c', '', 'x y'];
    const mutate = (lines) => lines.flatMap((line) => [[`${line}${rnd(3)}`], [], [line, words[rnd(5)]], [line], [line]][rnd(5)]).concat(rnd(4) ? [] : ['tail']);
    let checked = 0;
    for (let i = 0; i < 3000; i++) {
      const eol = rnd(4) ? '\n' : '\r\n';
      const text = (lines) => (lines.length ? lines.join(eol) + (rnd(4) ? eol : '') : '');
      const base = Array.from({ length: rnd(7) }, () => words[rnd(5)]);
      const stages = [text(base), text(mutate(base)), text(mutate(base))];
      const merge = open(...stages);
      for (const box of merge.model.boxes) {
        const decisions = [[], [['ours', 'take'], ['theirs', 'deny']], [['theirs', 'take'], ['ours', 'take']], [['ours', 'deny'], ['theirs', 'deny']], [['ours', 'take']]][rnd(5)];
        for (const [side, decision] of decisions) merge.decide(box.n, side, decision);
      }
      if (remaining(merge.state) === 0) continue;
      roundTrip(merge, stages);
      checked += 1;
    }
    expect(checked).toBeGreaterThan(500);
  });

  // Random classes, bounded: every decision order against a line model of the merge,
  // Accept All, a Save and reopen at a random point, Undo of a decision, and edits beside the boxes before a Save.
  it('seeded random merges: decisions in any order, Save and reopen anywhere, Undo, edits at the boxes\' edges', () => {
    let seed = 8; // mulberry32: the same cases on every run, no clock, no timer (REQ-TST-023)
    const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    const words = ['a', 'b', 'c', '', 'x y'];
    const mutate = (lines) => [...(rnd(5) ? [] : [`head${rnd(3)}`]), ...lines.flatMap((line) => [[`${line}${rnd(3)}`], [`${line}${rnd(3)}`], [], [line, words[rnd(5)] + rnd(3)], ['']][rnd(10)] ?? [line]), ...(rnd(4) ? [] : [`tail${rnd(3)}`])];
    const DECISIONS = { ours: [['ours', 'take'], ['theirs', 'deny']], theirs: [['theirs', 'take'], ['ours', 'deny']], ot: [['ours', 'take'], ['theirs', 'take']], to: [['theirs', 'take'], ['ours', 'take']], none: [['ours', 'deny'], ['theirs', 'deny']], none2: [['theirs', 'deny'], ['ours', 'deny']] };
    const KEYS = Object.keys(DECISIONS);
    const pick = (key, info) => ({ ours: info.ours, theirs: info.theirs, ot: [...info.ours, ...info.theirs], to: [...info.theirs, ...info.ours] })[key] ?? [];
    const fails = [];
    const fail = (what, detail) => { if (fails.length < 5) fails.push({ what, ...detail }); };
    const marker = /[^\n]<<<<<<< |[^\n]=======\r?\n|[^\n]>>>>>>> |>>>>>>> Theirs(?!\r?\n|$)/;
    const lines = (text) => text.split(/\r?\n/);
    const kinds = {};
    const reached = (kind) => { kinds[kind] = (kinds[kind] ?? 0) + 1; };
    let cases = 0;
    let edited = 0;
    // 1 000 cases, not 3 000 (2.3 s alone, past 5 s under load), as the case below is bounded too: every kind of case is asserted reached at least 20 times, so fewer cases cannot hide a kind.
    for (let i = 0; i < 1000; i++) {
      const eol = rnd(3) ? '\n' : '\r\n';
      const text = (list) => (list.length ? list.join(eol) + (rnd(3) ? eol : '') : '');
      const base = Array.from({ length: rnd(8) }, () => words[rnd(5)]);
      const stages = [text(base), text(mutate(base)), text(mutate(base))];
      const merge0 = open(...stages);
      const { infos } = merge0.model;
      if (infos.length === 0) continue;
      cases += 1;
      reached(eol === '\n' ? 'LF' : 'CRLF');
      const E = merge0.model.lineBreak;
      const segments = merge3(lines(stages[0]), lines(stages[1]), lines(stages[2]));
      const want = (keys) => { let c = 0; return segments.flatMap((s) => (s.kind === 'same' ? s.lines : s.kind === 'conflict' ? pick(keys[c++], s) : s.kind === 'theirs' ? s.theirs : s.ours)).join(E); };
      const keys = infos.map(() => KEYS[rnd(KEYS.length)]);
      for (const key of keys) reached(`key ${key}`);
      const order = infos.map((_, n) => n).sort(() => rnd(3) - 1);
      const apply = (merge, n) => { for (const [side, decision] of DECISIONS[keys[n]]) merge.decide(n, side, decision); };
      const ctx = { stages, keys, order };
      // A: one sitting, in a random order; Accept All from each side.
      for (const n of order) apply(merge0, n);
      if (merge0.text !== want(keys)) fail('one sitting', { ...ctx, got: merge0.text });
      for (const side of ['ours', 'theirs']) {
        const all = open(...stages);
        all.run(acceptAll(all.state, infos, side));
        if (all.text !== want(infos.map(() => side))) fail(`Accept All ${side}`, { ...ctx, got: all.text });
      }
      // K decided, Save, reopen, the rest decided; D: Undo of the next decision gives the same Save.
      const k = rnd(order.length);
      const diff3 = rnd(2) === 0;
      reached(diff3 ? 'diff3' : 'merge'); reached(k === 0 ? 'k none' : 'k some');
      const merge = open(...stages);
      for (const n of order.slice(0, k)) apply(merge, n);
      const file = savedText(merge.state, infos, LABELS, diff3);
      if (parseConflicts(lines(file).join('\n')).length !== remaining(merge.state)) fail('blocks != open', { ...ctx, k, file });
      if (marker.test(file) || (E === '\r\n' ? /[^\r]\n/.test(file) : /\r/.test(file))) fail('marker or line break', { ...ctx, k, file });
      const reopen = (saved) => (resumeModel({ base: stages[0], ours: stages[1], theirs: stages[2] }, saved) ? open(...stages, saved) : null);
      const again = reopen(file);
      if (!again) { fail('not resumed', { ...ctx, k, file }); continue; }
      if (again.text !== merge.text) fail('resumed text', { ...ctx, k, file, got: again.text });
      else if (savedText(again.state, again.model.infos, LABELS, diff3) !== file) fail('second Save', { ...ctx, k, file });
      for (const n of order.slice(k)) apply(again, n);
      if (again.text !== want(keys)) fail('after reopen', { ...ctx, k, file, got: again.text });
      if (k < order.length) {
        apply(merge, order[k]);
        merge.undo();
        if (savedText(merge.state, infos, LABELS, diff3) !== file) fail('Undo of a decision', { ...ctx, k, file });
      }
      // C: one to three edits at or between the open boxes' edges, then Save and reopen: nothing but line breaks
      // may differ, and no blank line comes back that was not in the view.
      const edit = open(...stages);
      for (const n of order.slice(0, k)) apply(edit, n);
      for (let e = 1 + rnd(3); e > 0; e--) {
        const boxesOpen = edit.state.field(boxes).filter((box) => !box.resolved);
        const box = boxesOpen[rnd(Math.max(1, boxesOpen.length))];
        const length = edit.state.doc.length;
        const mode = box ? rnd(6) : 5;
        let [from, to] = [[box?.from, box?.from], [box?.to, box?.to], [Math.max(0, (box?.from ?? 0) - 1 - rnd(2)), box?.from], [box?.to, Math.min(length, (box?.to ?? 0) + 1 + rnd(2))], [box?.to, boxesOpen[boxesOpen.indexOf(box) + 1]?.from], []][mode];
        if (from === undefined || to === undefined || to < from) { from = rnd(length + 1); to = Math.min(length, from + rnd(3)); reached('edit anywhere'); } else reached(`edit ${mode}`);
        const insert = rnd(5);
        reached(`insert ${insert}`);
        edit.type(from, to, ['', 'Z', '\n', 'Z\nW', '\nQ'][insert].replace(/\n/g, E));
      }
      if (remaining(edit.state) === 0) continue;
      edited += 1;
      const saved = savedText(edit.state, infos, LABELS, diff3);
      const detail = { ...ctx, k, doc: edit.text, saved };
      if (parseConflicts(lines(saved).join('\n')).length !== remaining(edit.state) || marker.test(saved)) { fail('edited: blocks', detail); continue; }
      const resumed = reopen(saved);
      if (!resumed) { fail('edited: not resumed', detail); continue; }
      const flat = (t) => t.replace(/\r?\n/g, '');
      const blanks = (t) => t.split(E).filter((line) => line === '').length;
      if (flat(resumed.text) !== flat(edit.text)) fail('edited: text lost or gained', { ...detail, got: resumed.text });
      else if (blanks(resumed.text) > blanks(edit.text)) fail('edited: blank line gained', { ...detail, got: resumed.text });
      else if (savedText(resumed.state, resumed.model.infos, LABELS, diff3) !== saved) fail('edited: second Save', detail);
      for (const n of order.slice(k)) { apply(edit, n); apply(resumed, n); }
      if (flat(resumed.text) !== flat(edit.text)) fail('edited: finish', { ...detail, got: resumed.text, sitting: edit.text });
    }
    expect(fails).toEqual([]);
    expect(cases).toBeGreaterThan(700);
    expect(edited).toBeGreaterThan(700);
    const KINDS = ['LF', 'CRLF', 'diff3', 'merge', 'k none', 'k some', ...KEYS.map((key) => `key ${key}`),
      ...[0, 1, 2, 3, 4, 'anywhere'].map((mode) => `edit ${mode}`), ...[0, 1, 2, 3, 4].map((insert) => `insert ${insert}`)];
    expect(KINDS.filter((kind) => (kinds[kind] ?? 0) < 20), JSON.stringify(kinds)).toEqual([]);
  }, 120_000); // synchronous and bounded: no time is asserted, only the runner's guard

  // Random classes, bounded: random runs of edits, decisions, Undo and Redo on one state, each
  // grouped or isolated in the history, checking after every step that (L) a letter typed inside a line away from
  // every open box is taken and Undo and Redo are never refused, (R) Save writes one block per open box on lines of
  // its own and resumes to the same text up to line breaks, (D) each open box decided gives the saved file with that
  // block resolved by hand (exactly, when the box stands on lines of its own), and at the end (U) Undo to the bottom
  // gives the opening state and Redo to the top the last one, text and every box. Each test stays well under the 5 s
  // timeout at a load several times the core count: 1 000 seeds in two tests of 500 from two start seeds (one test of
  // 1 000 took 0.8 s with coverage and timed out under load), a state Undo or Redo comes back to is checked once per
  // case, and every kind of step is asserted reached in each test, so fewer seeds cannot quietly leave one out. Of 11
  // equally likely steps two are Redo (Undo when there is nothing to redo), so 500 seeds reach Redo often enough.
  it.each([1, 2])('seeded random runs of edits, decisions, Undo and Redo: no lock-out, Save as decided, Undo to the opening (seed %i)', (first) => {
    let seed = first; // mulberry32: the same cases on every run, no clock, no timer (REQ-TST-023)
    const rnd = (n) => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    const words = ['a', 'b', 'c', '', '', 'x y'];
    const mutate = (lines) => [...(rnd(5) ? [] : [`head${rnd(3)}`]), ...lines.flatMap((line) => [[`${line}${rnd(3)}`], [`${line}${rnd(3)}`], [], [line, words[rnd(6)] + rnd(3)], ['']][rnd(10)] ?? [line]), ...(rnd(3) ? [] : [`tail${rnd(3)}`])];
    const DECISIONS = { ours: [['ours', 'take'], ['theirs', 'deny']], theirs: [['theirs', 'take'], ['ours', 'deny']], ot: [['ours', 'take'], ['theirs', 'take']], to: [['theirs', 'take'], ['ours', 'take']], none: [['ours', 'deny'], ['theirs', 'deny']] };
    const pick = (key, info) => ({ ours: info.ours, theirs: info.theirs, ot: [...info.ours, ...info.theirs], to: [...info.theirs, ...info.ours] })[key] ?? [];
    const fails = [];
    const fail = (what, detail) => { if (fails.length < 5) fails.push({ what, ...detail }); };
    const snap = (state) => JSON.stringify([state.sliceDoc(), state.field(boxes)]);
    const flat = (text) => text.replace(/\r?\n/g, '');
    const opens = (state) => state.field(boxes).filter((box) => !box.resolved).sort((a, b) => a.from - b.from || a.n - b.n);
    const ownLines = (state, box) => {
      const [a, z] = [state.doc.lineAt(box.from).from, state.doc.lineAt(box.to).to];
      if (opens(state).some((other) => other.n !== box.n && other.to >= a && other.from <= z)) return false;
      return box.lines > 0 ? a === box.from && z === box.to : box.past ? box.from === state.doc.length : a === box.from;
    };
    const byHand = (file, eol, index, lines) => {
      const out = []; let block = -1; let inside = false;
      for (const line of file.split(eol)) {
        if (!inside && line.startsWith('<<<<<<< ')) { inside = true; block += 1; out.push(...(block === index ? lines : [line])); continue; }
        if (inside) { if (block !== index) out.push(line); if (line.startsWith('>>>>>>> ')) inside = false; continue; }
        out.push(line);
      }
      return out.join(eol);
    };
    const step = (state, command) => { let next = null; command({ state, dispatch: (transaction) => { next = transaction.state; } }); return next; };
    const kinds = {};
    const reached = (kind) => { kinds[kind] = (kinds[kind] ?? 0) + 1; };
    let checked = new Set();
    const check = (state, model, stages, trail) => {
      // The same text and boxes give the same answers: a state Undo or Redo returns to was checked already.
      const key = snap(state);
      if (checked.has(key)) return;
      checked.add(key);
      const open = opens(state);
      const ctx = { stages, trail: [...trail], doc: state.sliceDoc() };
      for (let tries = 0, done = 0; tries < 12 && done < 2; tries++) {
        const at = rnd(state.doc.length + 1); const line = state.doc.lineAt(at);
        if (at === line.from || at === line.to || open.some((box) => at >= box.from - 1 && at <= box.to + 1)) continue;
        done += 1;
        if (state.update({ changes: { from: at, insert: 'q' }, userEvent: 'input.type' }).state.sliceDoc() === state.sliceDoc()) fail('L lock-out', { ...ctx, at });
      }
      if (open.length === 0) return;
      const file = savedText(state, model.infos, LABELS, false);
      if (parseConflicts(file.split(/\r?\n/).join('\n')).length !== open.length || /[^\n]<<<<<<< |[^\n]=======\r?\n|[^\n]>>>>>>> |>>>>>>> Theirs(?!\r?\n|$)/.test(file)) { fail('R blocks', { ...ctx, file }); return; }
      // Two conflicts with the same sides cannot be told apart in the file (resumeModel), as fuzz3 knows.
      const same = model.infos.some((a, i) => model.infos.some((b, j) => i < j && JSON.stringify([a.ours, a.theirs]) === JSON.stringify([b.ours, b.theirs])));
      const resumed = resumeModel(stages, file);
      if (!same && (!resumed || flat(resumed.text) !== flat(state.sliceDoc()))) fail('R resume', { ...ctx, file, resumed: resumed?.text });
      open.forEach((box, index) => {
        if (box.ours !== null || box.theirs !== null) return;
        for (const [key, decisions] of Object.entries(DECISIONS)) {
          let decided = state;
          for (const [side, decision] of decisions) { const spec = decide(decided, model.infos, box.n, side, decision); if (spec) decided = decided.update(spec).state; }
          const want = byHand(file, model.lineBreak, index, pick(key, model.infos[box.n]));
          const got = remaining(decided) ? savedText(decided, model.infos, LABELS, false) : decided.sliceDoc();
          reached(`D ${key}`);
          if (flat(got) !== flat(want) || (got !== want && ownLines(state, box))) fail('D decision != the saved file resolved by hand', { ...ctx, n: box.n, key, got, want });
        }
      });
    };
    let cases = 0;
    for (let i = 0; i < 500; i++) {
      const eol = rnd(4) ? '\n' : '\r\n';
      const text = (list) => (list.length ? list.join(eol) + (rnd(2) ? eol : '') : '');
      const base = Array.from({ length: rnd(7) }, () => words[rnd(6)]);
      const stages = { base: text(base), ours: text(mutate(base)), theirs: text(mutate(base)) };
      const model = mergeModel(stages);
      if (model.infos.length === 0) continue;
      cases += 1;
      const E = model.lineBreak;
      const isolate = rnd(2) === 0;
      reached(isolate ? 'isolated' : 'grouped'); reached(E === '\n' ? 'LF' : 'CRLF');
      checked = new Set();
      const run = (state, spec) => state.update(isolate ? { ...spec, annotations: [].concat(spec.annotations ?? [], isolateHistory.of('full')) } : spec).state;
      let state = EditorState.create({ doc: model.text, extensions: [history(), conflictExtensions(model)] });
      const opening = snap(state);
      const trail = [];
      check(state, model, stages, trail);
      for (let n = 2 + rnd(7); n > 0; n--) {
        const before = state; const op = Math.min(9, rnd(11)); const open = opens(state); const length = state.doc.length;
        if (op < 5) {
          const box = open.length ? open[rnd(open.length)] : null; const mode = rnd(8);
          let [from, to] = [rnd(length + 1), 0]; to = Math.min(length, from + rnd(3));
          if (box && mode === 0) [from, to] = [box.from, box.from];
          else if (box && mode === 1) [from, to] = [box.to, box.to];
          else if (box && mode === 2) [from, to] = [Math.max(0, box.from - 1 - rnd(2)), box.from];
          else if (box && mode === 3) [from, to] = [box.to, Math.min(length, box.to + 1 + rnd(2))];
          else if (box && mode === 4 && open.length > 1) { const j = rnd(open.length - 1); [from, to] = [open[j].to, open[j + 1].from]; if (rnd(2)) from = Math.min(to, from + 1); }
          else if (mode === 5) [from, to] = [0, length];
          else if (mode === 6) { const line = state.doc.lineAt(rnd(length + 1)); [from, to] = [line.from, Math.min(length, line.to + 1)]; }
          const insert = ['', '', 'Z', '\n', 'Z\nW', '\nQ', 'P\n'][rnd(7)].replace(/\n/g, E);
          if ((from === to && !insert) || state.sliceDoc(from, to) === insert) continue;
          state = run(state, { changes: { from, to, insert }, userEvent: insert ? 'input.type' : 'delete.selection' });
          trail.push(['edit', from, to, insert]);
          reached(`edit ${box && mode < 5 ? mode : mode >= 5 && mode < 7 ? mode : 'anywhere'}`);
        } else if (op < 8 && open.length) {
          const box = open[rnd(open.length)]; const side = rnd(2) ? 'ours' : 'theirs'; const decision = rnd(3) ? 'take' : 'deny';
          if (box[side] === decision) continue;
          const spec = decide(state, model.infos, box.n, side, decision);
          if (spec) state = run(state, spec);
          trail.push(['decide', box.n, side, decision]);
          reached(`decide ${side} ${decision}`);
        } else if ((op === 8 || (op === 9 && redoDepth(state) === 0)) && undoDepth(state) > 0) {
          // A 9 with nothing to redo undoes instead, so the next 9 has a Redo to do: Redo mid-run is no longer rare.
          const next = step(state, undo);
          if (!next || undoDepth(next) >= undoDepth(state)) fail('L Undo refused', { stages, trail: [...trail] }); else state = next;
          trail.push(['undo']);
          reached('undo');
        } else if (op === 9 && redoDepth(state) > 0) {
          const next = step(state, redo);
          if (!next || redoDepth(next) >= redoDepth(state)) fail('L Redo refused', { stages, trail: [...trail] }); else state = next;
          trail.push(['redo']);
          reached('redo');
        }
        if (state !== before) check(state, model, stages, trail);
      }
      for (let guard = 0; redoDepth(state) > 0 && guard < 200; guard++) state = step(state, redo) ?? state;
      const top = snap(state);
      let bottom = state;
      for (let guard = 0; undoDepth(bottom) > 0 && guard < 200; guard++) bottom = step(bottom, undo) ?? bottom;
      if (undoDepth(bottom) > 0 || snap(bottom) !== opening) fail('U Undo to the bottom', { stages, trail, opening, got: snap(bottom) });
      let again = bottom;
      for (let guard = 0; redoDepth(again) > 0 && guard < 200; guard++) again = step(again, redo) ?? again;
      if (snap(again) !== top) fail('U Redo to the top', { stages, trail, top, got: snap(again) });
    }
    expect(fails).toEqual([]);
    expect(cases).toBeGreaterThan(325);
    const KINDS = ['isolated', 'grouped', 'LF', 'CRLF', 'undo', 'redo', ...['ours', 'theirs'].flatMap((side) => [`decide ${side} take`, `decide ${side} deny`]),
      ...[0, 1, 2, 3, 4, 5, 6, 'anywhere'].map((mode) => `edit ${mode}`), ...Object.keys(DECISIONS).map((key) => `D ${key}`)];
    expect(KINDS.filter((kind) => (kinds[kind] ?? 0) < 20), JSON.stringify(kinds)).toEqual([]);
  });

  it('does not resume a file that is not such a save: no markers, a block edited inside, stages changed', () => {
    const merge = open(B, O, T);
    const file = saved(merge);
    expect(resumeModel({ base: B, ours: O, theirs: T }, file)).not.toBeNull();
    expect(resumeModel({ base: B, ours: O, theirs: T }, 'h\nx1\nm\nx2\nt\n')).toBeNull();
    expect(resumeModel({ base: B, ours: O, theirs: T }, file.replace('O2', 'O2 edited'))).toBeNull();
    expect(resumeModel({ base: B, ours: O, theirs: 'h\nT1\nm\nT3\nt\n' }, file)).toBeNull();
  });
});

describe('UT-CNF-040 — a large one-sided change past the diff\'s trace cap still merges', () => {
  it('opens a 3 000-line file with 1 200 renames on one side and one edit on the other with no conflict', () => {
    const base = Array.from({ length: 3000 }, (_, i) => (i % 2 && (i < 1200 || (i >= 1400 && i < 2600)) ? `  oldName(${i});` : `  other(${i});`));
    const ours = base.map((line) => line.replace('oldName', 'newName'));
    const theirs = base.map((line, i) => (i === 1300 ? `${line} // theirs` : line));
    const text = (lines) => `${lines.join('\n')}\n`;
    const model = mergeModel({ base: text(base), ours: text(ours), theirs: text(theirs) });
    // Not one replace over the whole middle, which shows one conflict where git merges it.
    expect(model.boxes).toHaveLength(0);
  }, 120_000); // synchronous and bounded: no time is asserted, only the runner's guard
});

describe('UT-CNF-040 — a conflict past the diff\'s step budget is flagged coarse', () => {
  const base = Array.from({ length: 6000 }, (_, i) => `y${i}`);
  // Ours changes every other line; theirs changes line 3 000, which ours changed differently.
  const ours = base.map((line, i) => (i % 2 ? line : `${line} ours`));
  const theirs = base.map((line, i) => (i === 3000 ? `${line} theirs` : line));
  const text = (lines) => `${lines.join('\n')}\n`;

  it('says which conflicts may hold unchanged lines, and only past the budget', () => {
    const coarse = mergeModel({ base: text(base), ours: text(ours), theirs: text(theirs) }, 1_000_000);
    expect(coarse.infos.length).toBeGreaterThan(0);
    expect(coarse.infos.some((info) => info.coarse)).toBe(true);
    // The control: with the real budget the same merge is exact — one one-line conflict, not coarse.
    const exact = mergeModel({ base: text(base), ours: text(ours), theirs: text(theirs) });
    expect(exact.infos).toHaveLength(1);
    expect(exact.infos[0].coarse).toBeUndefined();
  }, 120_000); // under load: no time is asserted, only the runner's guard
});

