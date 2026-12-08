/**
 * The three-pane comparison's alignment (src/core/diff/align.ts).
 *
 * @covers REQ-DIF-051, REQ-DIF-053, REQ-DIF-062
 */
import { describe, expect, it } from 'vitest';
import { lineChunks, mapLine, MAX_CELLS, LINEAR_STEPS } from '../src/core/diff/align.ts';

const lines = (text) => text.split('\n');

describe('UT-DIF-051 — which blocks of lines differ between two versions', () => {
  it('finds nothing in identical versions', () => {
    expect(lineChunks(lines('a\nb\nc'), lines('a\nb\nc'))).toEqual([]);
  });

  it('names an insertion, a deletion and a replacement with their ranges on both sides', () => {
    expect(lineChunks(lines('a\nc'), lines('a\nb\nc'))).toEqual([{ kind: 'insert', a: [1, 1], b: [1, 2] }]);
    expect(lineChunks(lines('a\nb\nc'), lines('a\nc'))).toEqual([{ kind: 'delete', a: [1, 2], b: [1, 1] }]);
    expect(lineChunks(lines('a\nb\nc'), lines('a\nB\nc'))).toEqual([{ kind: 'replace', a: [1, 2], b: [1, 2] }]);
  });

  it('keeps unchanged lines between changes out of every block', () => {
    const chunks = lineChunks(lines('1\n2\n3\n4\n5\n6'), lines('1\nX\n3\n4\nY\n6'));
    expect(chunks).toEqual([
      { kind: 'replace', a: [1, 2], b: [1, 2] },
      { kind: 'replace', a: [4, 5], b: [4, 5] },
    ]);
  });

  it('treats an oversized middle as one block rather than refusing', () => {
    const size = Math.ceil(Math.sqrt(MAX_CELLS)) + 2;
    const a = Array.from({ length: size }, (_, i) => `a${i}`);
    const b = Array.from({ length: size }, (_, i) => `b${i}`);
    expect(lineChunks(['same', ...a, 'end'], ['same', ...b, 'end'])).toEqual([
      { kind: 'replace', a: [1, size + 1], b: [1, size + 1] },
    ]);
  });
});

describe('UT-DIF-053 — where a line of one version lands in the other', () => {
  const chunks = lineChunks(lines('1\n2\n3\n4'), lines('1\nnew\nnew\n2\n3\n4'));

  it('moves in step before and after a change, shifted by what it added', () => {
    expect(chunks).toEqual([{ kind: 'insert', a: [1, 1], b: [1, 3] }]);
    expect(mapLine(chunks, 0, 'a')).toBe(0);
    expect(mapLine(chunks, 2, 'a')).toBe(4);
    expect(mapLine(chunks, 4, 'b')).toBe(2);
  });

  it('carries a line inside a block proportionally, and an empty side to its edge', () => {
    expect(mapLine(chunks, 1, 'a')).toBe(1);
    expect(mapLine(chunks, 2, 'b')).toBe(1);
  });
});

/** An LCS table: the oracle for small inputs (≤ 60 lines). */
function lcsLength(a, b) {
  const row = new Array(b.length + 1).fill(0);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    let diagonal = 0;
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const below = row[j];
      row[j] = a[i] === b[j] ? diagonal + 1 : Math.max(row[j], row[j + 1]);
      diagonal = below;
    }
  }
  return row[0];
}

/** Apply `chunks` to `a`, taking each changed block's lines from `b`. */
function apply(a, b, chunks) {
  const out = [];
  let at = 0;
  for (const { a: [a0, a1], b: [b0, b1] } of chunks) {
    out.push(...a.slice(at, a0), ...b.slice(b0, b1));
    at = a1;
  }
  return [...out, ...a.slice(at)];
}

/** A seeded generator, so a failure is reproducible from its seed. */
function random(seed) {
  let state = seed >>> 0;
  return () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** @covers REQ-DIF-051 */
describe('UT-DIF-051 — the blocks by Myers\' diff, minimal and without a cliff', () => {
  it('is a valid edit script, minimal in lines changed, for 2 000 random pairs (the old table as oracle)', () => {
    const failed = [];
    for (let seed = 1; seed <= 2000; seed += 1) {
      const next = random(seed);
      const text = () => Array.from({ length: Math.floor(next() * 60) }, () => 'abcde'[Math.floor(next() * 5)]);
      const a = text();
      const b = next() < 0.5 ? text() : a.map((line) => (next() < 0.2 ? 'xyz'[Math.floor(next() * 3)] : line));
      const chunks = lineChunks(a, b);
      const changed = chunks.reduce((sum, { a: [a0, a1], b: [b0, b1] }) => sum + (a1 - a0) + (b1 - b0), 0);
      // Blocks are in order, separated by at least one matched line, and never empty.
      const ordered = chunks.every((block, n) =>
        block.a[1] - block.a[0] + block.b[1] - block.b[0] > 0 && (n === 0 || block.a[0] > chunks[n - 1].a[1] - 1));
      // Checked in plain code and asserted once: 2 000 × a dozen `expect`s were four fifths of the case.
      if (apply(a, b, chunks).join('\n') !== b.join('\n') || changed !== a.length + b.length - 2 * lcsLength(a, b) || !ordered) {
        failed.push(seed);
      }
    }
    expect(failed).toEqual([]);
  }, 120_000); // synchronous and bounded: no time is asserted, only the runner's guard

  it('handles the degenerate ends: identical, one side empty, both empty', () => {
    expect(lineChunks(['a', 'b'], ['a', 'b'])).toEqual([]);
    expect(lineChunks([], ['a', 'b'])).toEqual([{ kind: 'insert', a: [0, 0], b: [0, 2] }]);
    expect(lineChunks(['a', 'b'], [])).toEqual([{ kind: 'delete', a: [0, 2], b: [0, 0] }]);
    expect(lineChunks([], [])).toEqual([]);
  });

  const file = Array.from({ length: 5000 }, (_, i) => `line ${i} ${'x'.repeat(i % 37)}`);

  it('keeps two edits far apart as two blocks, not one block over lines 10–4991', () => {
    const edited = file.slice();
    edited[10] = 'changed A';
    edited[4990] = 'changed B';
    expect(lineChunks(file, edited)).toEqual([
      { kind: 'replace', a: [10, 11], b: [10, 11] },
      { kind: 'replace', a: [4990, 4991], b: [4990, 4991] },
    ]);
  });

  it('aligns 200 spread edits in a 5 000-line file as 200 blocks, its trace ≤ 2 MB, not one block', () => {
    const edited = file.slice();
    for (let k = 0; k < 200; k += 1) edited[12 + k * 24] = `edited ${k}`;
    const chunks = lineChunks(file, edited);
    expect(chunks).toHaveLength(200);
    // The trace is (D+1)² 32-bit integers for D changed lines, by construction.
    const changed = chunks.reduce((sum, { a: [a0, a1], b: [b0, b1] }) => sum + (a1 - a0) + (b1 - b0), 0);
    expect(changed).toBe(400);
    expect((changed + 1) ** 2 * 4).toBeLessThan(2 * 1024 * 1024);
    // Its time is the perf gate's (`alignLines`, this case ×20 against a node-24 baseline): a
    // millisecond bound here failed under coverage and a loaded machine.
  });

  // How its cost compares with the O(n·m) table it replaced is IT-DIF-062, under the `perf` label.

  it('falls back to one block past the safety valve without searching (two unrelated 3 000-line texts)', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a ${i}`);
    const b = Array.from({ length: 3000 }, (_, i) => `b ${i}`);
    expect(lineChunks(a, b)).toEqual([{ kind: 'replace', a: [0, 3000], b: [0, 3000] }]);
    // D would be 6 000: (D+1)² is 36 million cells, past the valve.
    expect(6001 ** 2).toBeGreaterThan(MAX_CELLS);
    // "Quickly", counted rather than timed (a 500 ms bound read 851 ms at load 30): with a budget
    // of one step the answer is the same and not coarse, so it came from the no-common-line
    // check, which searches nothing. The control: one line in common, and that budget leaves it coarse.
    expect(lineChunks(a, b, MAX_CELLS, 1)).toEqual([{ kind: 'replace', a: [0, 3000], b: [0, 3000] }]);
    // (In the middle: a common first or last line would be trimmed before the search.)
    const middle = (lines) => [...lines.slice(0, 1500), '}', ...lines.slice(1500)];
    expect(lineChunks(middle(a), middle(b), MAX_CELLS, 1).some((chunk) => chunk.coarse)).toBe(true);
  }, 120_000); // synchronous and bounded: no time is asserted, only the runner's guard
});

describe('UT-DIF-051 — past the trace\'s cap, the same minimal diff in linear space', () => {
  /** Apply the chunks to `a`; with the lines they leave alone, they must rebuild `b`. */
  const rebuild = (a, b, chunks) => {
    const out = [];
    let i = 0;
    for (const chunk of chunks) {
      out.push(...a.slice(i, chunk.a[0]), ...b.slice(chunk.b[0], chunk.b[1]));
      i = chunk.a[1];
    }
    return [...out, ...a.slice(i)];
  };
  const cost = (chunks) => chunks.reduce((sum, chunk) => sum + chunk.a[1] - chunk.a[0] + chunk.b[1] - chunk.b[0], 0);
  /** A deterministic generator, so a failure names its seed. */
  const random = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

  it('finds an edit as short as the trace\'s, and a valid one, on 300 random pairs', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = random(seed);
      const word = () => 'abcdef'[Math.floor(next() * 6)];
      const a = Array.from({ length: Math.floor(next() * 40) }, word);
      const b = a.flatMap((line) => (next() < 0.2 ? [] : next() < 0.2 ? [word(), line] : [line]));
      const trace = lineChunks(a, b);
      const linear = lineChunks(a, b, 1);
      expect(rebuild(a, b, linear), `seed ${seed}`).toEqual(b);
      expect(cost(linear), `seed ${seed}`).toBe(cost(trace));
    }
  });

  it('aligns 3 000 changed lines in a 6 000-line file exactly, past the trace\'s cap', () => {
    const a = Array.from({ length: 6000 }, (_, i) => `y${i}`);
    const b = a.map((line, i) => (i % 2 ? line : `${line}!`));
    expect(3001 ** 2).toBeGreaterThan(MAX_CELLS); // the control: the linear path, not the trace
    const chunks = lineChunks(a, b);
    expect(chunks).toHaveLength(3000);
    expect(chunks.every((chunk) => chunk.kind === 'replace' && chunk.a[1] - chunk.a[0] === 1 && !chunk.coarse)).toBe(true);
  }, 120_000);

  it('stays bounded: past its step budget what is left is whole blocks, flagged coarse, still a valid edit', () => {
    const a = Array.from({ length: 6000 }, (_, i) => `y${i}`);
    const b = a.map((line, i) => (i % 2 ? line : `${line}!`));
    const chunks = lineChunks(a, b, MAX_CELLS, 1_000_000);
    expect(rebuild(a, b, chunks)).toEqual(b);
    expect(cost(chunks)).toBeGreaterThan(6000); // 3 000 one-line replaces would cost 6 000
    expect(chunks.some((chunk) => chunk.coarse)).toBe(true);
    // Only the blocks left whole are flagged: a block that changes one line was split exactly.
    expect(chunks.filter((chunk) => chunk.a[1] - chunk.a[0] === 1).every((chunk) => !chunk.coarse)).toBe(true);
    expect(LINEAR_STEPS).toBe(80_000_000);
  }, 120_000);

  it('keeps 1 200 one-sided renames in a 3 000-line file as separate blocks', () => {
    const a = Array.from({ length: 3000 }, (_, i) => (i % 2 && (i < 1200 || (i >= 1400 && i < 2600)) ? `oldName(${i});` : `other(${i});`));
    const b = a.map((line) => line.replace('oldName', 'newName'));
    const chunks = lineChunks(a, b);
    // The control: past the cap — D is 2 400, (D+1)² over 4 million.
    expect(2401 ** 2).toBeGreaterThan(MAX_CELLS);
    expect(chunks).toHaveLength(1200);
    expect(chunks.every((chunk) => chunk.kind === 'replace' && chunk.a[1] - chunk.a[0] === 1)).toBe(true);
  });
});
