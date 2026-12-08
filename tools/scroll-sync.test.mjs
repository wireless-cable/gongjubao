/**
 * UT-DIF-053 — synced scrolling from the lines as drawn.
 */
import { describe, it, expect } from 'vitest';
import { mapLine } from '../src/core/diff/align.ts';
import { lineAtY, yAtLine, middleLine, scrollTopFor, evenTop } from '../src/core/diff/scroll-sync.ts';

const LINE = 18;

/** A column of `lines` lines, `LINE` px each, except the heights `tall` gives. */
function column(lines, { tall = {}, scrollTop = 0, clientHeight = 360 } = {}) {
  const tops = [0];
  for (let line = 0; line < lines; line += 1) tops.push(tops[line] + (tall[line] ?? LINE));
  return { lines, top: (line) => tops[Math.min(Math.max(line, 0), lines)], scrollTop, clientHeight, scrollHeight: tops[lines] };
}

/**
 * The merged column of the case: lines 10–39 are a conflict's base text, replaced by one
 * CONFLICT box five lines tall (title, three shown lines, padding), so they share its 90 px.
 */
function merged(scrollTop = 0) {
  const box = { firstLine: 10, lastLine: 39, top: 10 * LINE, bottom: 10 * LINE + 5 * LINE };
  const blockOf = (line) => line < 10
    ? { firstLine: line, lastLine: line, top: line * LINE, bottom: (line + 1) * LINE }
    : line <= 39 ? box
      : { firstLine: line, lastLine: line, top: box.bottom + (line - 40) * LINE, bottom: box.bottom + (line - 39) * LINE };
  const lines = 80;
  return { lines, top: evenTop(lines, blockOf), scrollTop, clientHeight: 360, scrollHeight: box.bottom + 40 * LINE };
}

/** The right side's three-line change opposite the box: side lines 10–12, merged 10–39. */
const chunks = [{ kind: 'replace', a: [10, 13], b: [10, 40] }];

/** Where the old code put the merged column for a right column scrolled to `scrollTop`. */
const oldScrollTop = (scrollTop, clientHeight = 360) =>
  mapLine(chunks, (scrollTop + clientHeight / 2) / LINE, 'a') * LINE - clientHeight / 2;

/** Where the new code puts it. */
const newScrollTop = (source) => scrollTopFor(merged(), mapLine(chunks, middleLine(source), 'a'));

/** @covers REQ-DIF-053 */
describe('UT-DIF-053 — synced scrolling from the lines as drawn', () => {
  it('reads a fractional line from a height and back, through tall lines', () => {
    const tall = column(5, { tall: { 2: 54 } });
    expect(lineAtY(tall, 36)).toBe(2);
    expect(lineAtY(tall, 63)).toBe(2.5);
    expect(lineAtY(tall, 90)).toBe(3);
    expect(yAtLine(tall, 2.5)).toBe(63);
    expect(yAtLine(tall, 5)).toBe(tall.top(5));
    expect(lineAtY(tall, -5)).toBe(0);
    expect(lineAtY(tall, 10_000)).toBe(5);
  });

  it('puts the middle of the scrolled column opposite its counterpart across a CONFLICT box', () => {
    // The right column's middle at side line 11.5, the middle of its three-line change.
    const right = column(60, { scrollTop: 11.5 * LINE - 180 });
    const box = merged();
    const middleOfBox = (box.top(10) + box.top(40)) / 2;
    const placed = newScrollTop(right);
    expect(placed + 180).toBeCloseTo(middleOfBox, 6);
    // The control: lineHeight × line put the merged middle 12.5 lines below the box's middle.
    expect((oldScrollTop(right.scrollTop) + 180 - middleOfBox) / LINE).toBeCloseTo(12.5, 6);
  });

  it('keeps the lines after the box level, where the old placement sheared by the box\'s missing height', () => {
    const right = column(60, { scrollTop: 30 * LINE - 180 });
    // Side line 30 is merged line 57, drawn 17 lines below the box's bottom.
    const expected = merged().top(57);
    expect(newScrollTop(right) + 180).toBeCloseTo(expected, 6);
    expect((oldScrollTop(right.scrollTop) + 180 - expected) / LINE).toBeCloseTo(25, 6);
  });

  it('is monotonic: a lower point in one column is never a higher one in the other', () => {
    let last = -Infinity;
    for (let top = 0; top <= 60 * LINE; top += 3) {
      const placed = newScrollTop(column(60, { scrollTop: top }));
      expect(placed).toBeGreaterThanOrEqual(last);
      last = placed;
    }
    // And back the other way, from the merged column.
    last = -Infinity;
    for (let top = 0; top <= merged().scrollHeight; top += 3) {
      const line = mapLine(chunks, middleLine(merged(top)), 'b');
      const placed = scrollTopFor(column(60), line);
      expect(placed).toBeGreaterThanOrEqual(last);
      last = placed;
    }
  });

  it('stops each column at its own ends', () => {
    expect(scrollTopFor(merged(), 0)).toBe(0);
    const box = merged();
    expect(scrollTopFor(box, box.lines)).toBe(box.scrollHeight - box.clientHeight);
    expect(scrollTopFor(column(5), 3)).toBe(0); // shorter than its view: never scrolls
  });

  it('is safe on an empty column, zero-height lines and an empty block list', () => {
    const empty = { lines: 0, top: () => 0, scrollTop: 0, clientHeight: 100, scrollHeight: 0 };
    expect(lineAtY(empty, 50)).toBe(0);
    expect(yAtLine(empty, 3)).toBe(0);
    expect(scrollTopFor(empty, 3)).toBe(0);
    const flat = column(4, { tall: { 1: 0, 2: 0 } });
    expect(lineAtY(flat, LINE)).toBeGreaterThanOrEqual(1);
    expect(Number.isFinite(lineAtY(flat, LINE))).toBe(true);
    expect(evenTop(0, () => { throw new Error('never asked'); })(0)).toBe(0);
  });

  it('shares a replaced range\'s height evenly between its lines', () => {
    const box = merged();
    expect(box.top(10)).toBe(180);
    expect(box.top(25)).toBe(180 + 45);
    expect(box.top(40)).toBe(270);
    expect(box.top(80)).toBe(box.scrollHeight);
  });
});
