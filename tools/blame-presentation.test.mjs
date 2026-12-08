/**
 * What the blame column shows, and how much of it (REQ-BLM-021, REQ-BLM-022, REQ-BLM-023),
 * and where it goes (REQ-BLM-025).
 *
 * @covers REQ-BLM-021, REQ-BLM-022, REQ-BLM-023, REQ-BLM-025, REQ-BLM-026
 *
 * Blame is concise: of the lines of one change only the first is annotated, with a graphical
 * indicator down to the last one it belongs to; each author has a colour of their own, the same
 * name always the same colour; the hash and the time are off by default.
 *
 * All three pull the same way: the annotation column is subtracted from the width of the code
 * beside it, so everything in it is paid for by the text the user came to read.
 */

import { describe, it, expect } from 'vitest';
import {
  runsOf, annotationLines, annotationFor, authorColour, authorColours, columnAnnotation,
  RUN_BAND, RUN_CONTINUES, RUN_ENDS, DEFAULT_COLUMNS, MAX_COLUMN,
  hoverWindow,
} from '../src/core/blame/presentation.ts';
import { LANE_COLOUR_IDS } from '../src/core/log/lane-colours.ts';
import { scrollTarget, paneContent } from '../src/core/blame/pane.ts';
import { annotationWidth, padAnnotation } from '../src/core/blame/blame.ts';

const line = (number, hash) => ({ line: number, originalLine: number, hash });

describe('UT-BLM-021 — one annotation per run of lines', () => {
  it('groups consecutive lines from one commit', () => {
    const runs = runsOf([line(1, 'a'), line(2, 'a'), line(3, 'a'), line(4, 'b')]);
    expect(runs).toEqual([
      { hash: 'a', from: 1, to: 3 },
      { hash: 'b', from: 4, to: 4 },
    ]);
  });

  it('starts a new run when the same commit reappears after somebody else', () => {
    // Two stretches separated by another commit's line are two stretches, and drawing them as
    // one would put a continuation mark on a line that belongs to neither.
    expect(runsOf([line(1, 'a'), line(2, 'b'), line(3, 'a')])).toEqual([
      { hash: 'a', from: 1, to: 1 },
      { hash: 'b', from: 2, to: 2 },
      { hash: 'a', from: 3, to: 3 },
    ]);
  });

  it('starts a new run across a gap in the line numbers', () => {
    expect(runsOf([line(1, 'a'), line(5, 'a')])).toEqual([
      { hash: 'a', from: 1, to: 1 },
      { hash: 'a', from: 5, to: 5 },
    ]);
  });

  it('annotates the first line of a run and leaves the rest without text', () => {
    // The whole of the report: a file whose last change touched fifty consecutive lines
    // repeated the same name fifty times, obscuring the one boundary that carries meaning.
    const lines = [line(1, 'a'), line(2, 'a'), line(3, 'a'), line(4, 'b'), line(5, 'c'), line(6, 'c')];
    expect(annotationLines(lines, (hash) => `by ${hash}`)).toEqual([
      'by a', '', '',
      'by b',
      'by c', '',
    ]);
  });

  it('carries no text on any later line of a run, the last included', () => {
    // No grey lines: the band is the column's background, padded to
    // its width by `padAnnotation`; there is no glyph, and the run's end is the next annotation.
    const lines = Array.from({ length: 50 }, (_, index) => line(index + 1, 'a'));
    const texts = annotationLines(lines, () => 'first');
    expect(texts[0]).toBe('first');
    expect(texts.slice(1)).toEqual(Array(49).fill(''));
    expect(RUN_BAND).toBe('');
  });

  it('keeps the strokes in the pane, where no band can be drawn (REQ-BLM-025)', () => {
    const lines = [line(1, 'a'), line(2, 'a'), line(3, 'a'), line(4, 'b'), line(5, 'c'), line(6, 'c')];
    expect(annotationLines(lines, (hash) => `by ${hash}`, true)).toEqual([
      'by a', RUN_CONTINUES, RUN_ENDS,
      'by b',
      'by c', RUN_ENDS,
    ]);
    expect([...RUN_CONTINUES]).toHaveLength(1);
    expect([...RUN_ENDS]).toHaveLength(1);
  });

  it('keys on the commit, not on how the annotation reads', () => {
    // Two commits by the same author on the same day render identically and are still two
    // runs. Collapsing them would hide the one boundary in the file that carries information.
    const lines = [line(1, 'a'), line(2, 'b')];
    expect(annotationLines(lines, () => 'Alice · 2026-01-01')).toEqual([
      'Alice · 2026-01-01', 'Alice · 2026-01-01',
    ]);
  });

  it('leaves a one-line run alone', () => {
    expect(annotationLines([line(1, 'a')], () => 'only')).toEqual(['only']);
  });

  it('pads a continuation to the column\'s width, so the band is as wide as the annotation', () => {
    // REQ-BLM-002's uniform width: the band occupies the column rather than narrowing it.
    const texts = ['Alice 2026-01-01', RUN_BAND];
    const width = annotationWidth(texts);
    expect([...padAnnotation(RUN_BAND, width)]).toHaveLength(width);
    expect(padAnnotation(RUN_BAND, width).trim()).toBe('');
  });
});

describe('UT-BLM-023 — the annotation shows the name and the date', () => {
  const commit = { hash: 'abcdef0123456789', author: 'Alice', authorEmail: 'a@a' };
  const parts = { name: 'Alice', date: '2026-01-02', time: '03:04' };

  it('shows neither the hash nor the time by default', () => {
    // Eight characters of hash on every line of a file, to show something nobody reads off a
    // gutter and everybody copies from the hover.
    expect(DEFAULT_COLUMNS).toEqual({ hash: false, time: false });
    expect(annotationFor(commit, parts)).toBe('Alice 2026-01-02');
  });

  it('adds each when it is asked for, in a stable order', () => {
    expect(annotationFor(commit, parts, { hash: true, time: false })).toBe('abcdef01 Alice 2026-01-02');
    expect(annotationFor(commit, parts, { hash: false, time: true })).toBe('Alice 2026-01-02 03:04');
    expect(annotationFor(commit, parts, { hash: true, time: true }))
      .toBe('abcdef01 Alice 2026-01-02 03:04');
  });

  it('leaves no double space when a part is absent', () => {
    // The parts are joined after the empty ones are dropped, not before — otherwise every
    // default annotation would carry the gap where the hash used to be, and REQ-BLM-002's
    // padding would make that gap the same width on every line of the file.
    expect(annotationFor(commit, parts)).not.toMatch(/ {2}/);
    expect(annotationFor(commit, { name: 'Alice', date: '2026-01-02' }, { hash: false, time: true }))
      .toBe('Alice 2026-01-02');
  });
});

describe('UT-BLM-022 — an author is one colour, and it comes from the theme', () => {
  it('gives the same author the same colour, always', () => {
    expect(authorColour('alice@example.com')).toBe(authorColour('alice@example.com'));
  });

  it('treats a recapitalised address as the same person', () => {
    // Somebody who recapitalises their identity is not a different person — the rule
    // `authorDiffers` already applies in the log.
    expect(authorColour('Alice@Example.COM ')).toBe(authorColour('alice@example.com'));
  });

  it('only ever returns a contributed colour id', () => {
    // REQ-A11Y-010 allows no literal colours, so the palette is contributed ids and nothing
    // else — and it is `LANE_COLOUR_IDS`, reused rather than a second palette beside it.
    for (const email of ['a@a', 'b@b', 'someone@somewhere.example', '', 'ünïcode@example.com']) {
      expect(LANE_COLOUR_IDS).toContain(authorColour(email));
    }
  });

  it('spreads authors across the palette rather than piling them on one colour', () => {
    // The control: a hash that returned a constant would satisfy every test above.
    const used = new Set(Array.from({ length: 60 }, (_, index) => authorColour(`dev${index}@example.com`)));
    expect(used.size).toBe(LANE_COLOUR_IDS.length);
  });

  it('collides by design, and stably', () => {
    // More authors than colours is the normal case. What matters is that nothing reassigns:
    // two authors sharing a colour is not a claim that they are one person, and the name is
    // written out in full beside it (REQ-A11Y-004).
    const first = Array.from({ length: 30 }, (_, index) => authorColour(`x${index}@e`));
    const again = Array.from({ length: 30 }, (_, index) => authorColour(`x${index}@e`));
    expect(again).toEqual(first);
  });
});

/**
 * UT-BLM-025 — the pane that leaves the line's own text where it is.
 *
 * @covers REQ-BLM-025
 *
 * The annotation is a pane beside the code, not inline with it. The measurement that ruled out the alternatives is
 * in `src/blame/pane.ts`: a `before` attachment is part of the text flow whoever writes it,
 * and the glyph margin is a row of squares one line-height wide with no width to set.
 *
 * What is testable without an editor is the part with a decision in it — when a
 * synchronised pane must *not* follow, which is what stops two editors correcting each
 * other forever.
 */
describe('UT-BLM-025 — a pane scrolled in step with the file', () => {
  it('follows the leader when they are apart', () => {
    expect(scrollTarget(120, 0)).toBe(120);
    expect(scrollTarget(0, 120)).toBe(0);
  });

  it('does nothing when the follower is already there, which is how the echo dies', () => {
    // Both editors follow each other: revealing a line in the pane fires the same event for
    // the pane, which would push the file back. A pane already showing that line has nothing
    // to do, so the echo stops on arrival instead of bouncing.
    expect(scrollTarget(120, 120)).toBeNull();
  });

  it('tolerates one line, because the end of a document cannot be scrolled to the top', () => {
    // `AtTop` is exact for a line that can be at the top, and the last screenful cannot be:
    // revealing line 9 990 of 10 000 leaves the top wherever the document allows. Strict
    // equality there is two editors disagreeing by one line forever.
    expect(scrollTarget(9_990, 9_989)).toBeNull();
    expect(scrollTarget(9_990, 9_991)).toBeNull();
    expect(scrollTarget(9_990, 9_988)).toBe(9_990);
  });

  it('is one pane line per file line, which is the whole of the alignment', () => {
    // Nothing else keeps them together — the two editors are scrolled to the same top line,
    // so a pane one line short would misattribute everything below the gap.
    const texts = ['alice 2026-01-01', '│', '╵', 'bob 2026-02-02'];
    expect(paneContent(texts).split('\n')).toHaveLength(texts.length);
    expect(paneContent(texts).split('\n')[3]).toBe('bob 2026-02-02');
  });

  it('keeps an empty annotation as a line rather than dropping it', () => {
    // A line git could not attribute still has to occupy its row, or every line after it
    // shifts up by one and the pane starts lying.
    expect(paneContent(['a', '', 'c']).split('\n')).toEqual(['a', '', 'c']);
  });
});

/**
 * The column aligns, is bounded, and tells its people apart (REQ-BLM-026).
 *
 * @covers REQ-BLM-026
 *
 * The name is left-aligned and the date and time right-aligned, in at most 40 characters, and each
 * author has a bright colour of their own in each file.
 */
describe('UT-BLM-026 — the annotation column aligns and is bounded', () => {
  const NBSP = '\u00a0';

  it('pushes the name left and the moment right, to one width', () => {
    const rows = [
      columnAnnotation({ left: 'Ada Lovelace', right: '2026-01-02' }, 30),
      columnAnnotation({ left: 'Bo', right: '2026-11-30' }, 30),
    ];
    for (const row of rows) expect([...row]).toHaveLength(30);
    expect(rows[0].startsWith('Ada Lovelace')).toBe(true);
    expect(rows[1].startsWith('Bo')).toBe(true);
    // The dates share a column, which is the whole of the request: same width, same end.
    for (const row of rows) expect(row.endsWith('-')).toBe(false);
    expect(rows.every((row) => row.slice(-10).match(/^\d{4}-\d{2}-\d{2}$/))).toBe(true);
  });

  it('fills with non-breaking spaces, because contentText is HTML', () => {
    // A run of ordinary spaces collapses to one in a decoration attachment — measured, and the
    // reason `padAnnotation` had to be corrected too. A column padded with them is a column
    // only in the arithmetic.
    const row = columnAnnotation({ left: 'a', right: 'b' }, 10);
    expect(row).toBe(`a${NBSP.repeat(8)}b`);
    expect(row).not.toContain(' ');
  });

  it('truncates the name and never the date', () => {
    // A date is fixed-width and readable only whole; a shortened name is still a name, and the
    // hover carries it in full either way (REQ-BLM-023).
    const row = columnAnnotation({ left: 'Bartholomew Featherstonehaugh', right: '2026-01-02' }, 16);
    expect([...row]).toHaveLength(16);
    expect(row.endsWith('2026-01-02')).toBe(true);
    expect(row.startsWith('Barth')).toBe(true);
  });

  it('keeps at least one space between the two halves', () => {
    const row = columnAnnotation({ left: 'Ada', right: '2026-01-02' }, 11);
    expect(row).toBe(`${NBSP}2026-01-02`);
  });

  it('caps at forty characters by default, which is the number the report gave', () => {
    expect(MAX_COLUMN).toBe(40);
    expect([...columnAnnotation({ left: 'x'.repeat(80), right: 'y'.repeat(80) })]).toHaveLength(40);
  });

  it('gives two authors in one file two colours', () => {
    // The defect: `authorColour` alone is stable and collides, and the two who collide are
    // exactly the two the reader is trying to tell apart.
    const clashing = findCollision();
    const assigned = authorColours(clashing);
    expect(authorColour(clashing[0])).toBe(authorColour(clashing[1]));
    expect(assigned.get(clashing[0])).not.toBe(assigned.get(clashing[1]));
  });

  it('keeps the stable colour where nothing else has taken it', () => {
    // REQ-BLM-022 still holds where it can: a face keeps its colour wherever you meet it.
    const assigned = authorColours(['ada@example.invalid', 'bob@example.invalid']);
    for (const [email, colour] of assigned) {
      if (colour !== authorColour(email)) continue;
      expect(colour).toBe(authorColour(email));
    }
    expect(assigned.get('ada@example.invalid')).toBe(authorColour('ada@example.invalid'));
  });

  it('answers once per author however many lines they hold', () => {
    const assigned = authorColours(['a@x', 'a@x', 'A@X ', 'b@x']);
    expect(assigned.size).toBe(2);
    expect(assigned.get('a@x')).toBe(assigned.get('a@x'));
  });

  it('draws only from the theme palette, past the point it runs out', () => {
    const many = Array.from({ length: LANE_COLOUR_IDS.length + 4 }, (_, at) => `person-${at}@x`);
    const assigned = authorColours(many);
    expect(assigned.size).toBe(many.length);
    for (const colour of assigned.values()) expect(LANE_COLOUR_IDS).toContain(colour);
  });
});

/** Two addresses `authorColour` puts on one colour, found rather than assumed. */
function findCollision() {
  const seen = new Map();
  for (let at = 0; at < 10_000; at += 1) {
    const email = `person-${at}@example.invalid`;
    const colour = authorColour(email);
    const first = seen.get(colour);
    if (first) return [first, email];
    seen.set(colour, email);
  }
  throw new Error('authorColour never collided in 10 000 addresses, so the test proves nothing');
}

/** @covers REQ-BLM-023 */
describe('UT-BLM-023 — the hover window is the view and a screen either side', () => {
  it('takes in a screen above and below each visible range, and nothing further', () => {
    const near = hoverWindow([{ start: 100, end: 149 }]);
    expect([49, 50, 100, 149, 199, 200].map(near)).toEqual([false, true, true, true, true, false]);
  });
  it('covers each range of a folded view, and nothing with no view at all', () => {
    const near = hoverWindow([{ start: 0, end: 9 }, { start: 500, end: 509 }]);
    expect([0, 19, 20, 489, 490, 519, 520].map(near)).toEqual([true, true, false, false, true, true, false]);
    expect(hoverWindow([])(0)).toBe(false);
  });
});
