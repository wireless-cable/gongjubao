/**
 * Line alignment for the three-pane comparison (REQ-DIF-030): which blocks of lines differ
 * between two versions, and where a line in one lands in the other.
 *
 * The three-pane view draws a side-by-side connector for every changed block and scrolls the
 * panes together, and both need the same two answers. git computes the same thing, but the
 * three versions here include the working tree and the index, so one routine over three
 * strings is simpler than three different git invocations — and pure, so it is tested
 * without a repository.
 */

/** A block that differs: line ranges `[start, end)` on each side, zero-based. */
export interface Chunk {
  readonly kind: 'insert' | 'delete' | 'replace';
  readonly a: readonly [number, number];
  readonly b: readonly [number, number];
  /** Past `LINEAR_STEPS` this block was not split further: it may hold unchanged lines. */
  readonly coarse?: true;
}

/**
 * The safety valve: the most cells the edit trace may hold. Myers' trace is `(D+1)²`
 * integers for `D` changed lines, so 4 000 000 is about 16 MB, reached near D = 2 000. Past it
 * the unresolved middle is one `replace`, which keeps the view correct at both ends — reached
 * only by pathological inputs (two unrelated 2 000-line texts), not by an edited file.
 */
export const MAX_CELLS = 4_000_000;

/**
 * The blocks that differ between `a` and `b` (REQ-DIF-030).
 *
 * The common start and end are trimmed, then the middle is diffed with Myers' O((N+M)·D)
 * algorithm over interned lines, so the cost follows the number of changed lines rather than
 * the file's size squared: 200 edits spread over 5 000 lines is a few milliseconds and well under
 * a megabyte, where the LCS table it replaced needed ~92 MB and so collapsed the whole middle
 * into one block. The result is minimal in lines changed, as the table's was.
 *
 * **Ties.** Where two alignments change as few lines, Myers takes the deletion when both
 * neighbours reach equally far — the table's walk did the same (it moved down while the cell
 * below was at least the cell to the right), so the chunks keep the shapes the views drew.
 */
export function lineChunks(a: readonly string[], b: readonly string[], maxCells = MAX_CELLS, steps = LINEAR_STEPS): Chunk[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0) return [chunk(start, endA, start, endB)];

  // Lines as integers, so the inner loop compares numbers.
  const ids = new Map<string, number>();
  const intern = (line: string): number => {
    let id = ids.get(line);
    if (id === undefined) ids.set(line, id = ids.size);
    return id;
  };
  const A = Int32Array.from({ length: n }, (_, x) => intern(a[start + x] as string));
  const B = Int32Array.from({ length: m }, (_, y) => intern(b[start + y] as string));

  // Forward Myers: V[k] is the furthest x reached on diagonal k = x − y; `trace[d]` is V after
  // step d, for diagonals −d…d only, which is what the walk back reads.
  const offset = n + m + 1;
  const V = new Int32Array(2 * offset + 1);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= n + m; d += 1) {
    if ((d + 1) * (d + 1) > maxCells) return chunksOf(start, ...linearMarks(A, B, steps));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (V[offset + k - 1] as number) < (V[offset + k + 1] as number))
        ? V[offset + k + 1] as number
        : (V[offset + k - 1] as number) + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) {
        x += 1;
        y += 1;
      }
      V[offset + k] = x;
      if (x >= n && y >= m) found = d;
      if (found >= 0) break;
    }
    trace.push(V.slice(offset - d, offset + d + 1));
    if (found >= 0) break;
  }

  // Walk back from the end, marking each deleted line of a and inserted line of b.
  const deleted = new Uint8Array(n);
  const inserted = new Uint8Array(m);
  let x = n;
  let y = m;
  for (let d = found; d > 0; d -= 1) {
    const before = trace[d - 1] as Int32Array; // diagonals −(d−1)…d−1, at index k + d − 1
    const at = (k: number): number => before[k + d - 1] as number;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
    }
    if (down) inserted[prevY] = 1;
    else deleted[prevX] = 1;
    x = prevX;
    y = prevY;
  }

  return chunksOf(start, deleted, inserted);
}

/** Each run of changes between two matched lines is one chunk; `start` is where the marks begin. */
function chunksOf(start: number, deleted: Uint8Array, inserted: Uint8Array, coarse?: [Uint8Array, Uint8Array]): Chunk[] {
  const n = deleted.length;
  const m = inserted.length;
  const chunks: Chunk[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if ((i < n && deleted[i]) || (j < m && inserted[j])) {
      const i0 = i;
      const j0 = j;
      while (i < n && deleted[i]) i += 1;
      while (j < m && inserted[j]) j += 1;
      const block = chunk(start + i0, start + i, start + j0, start + j);
      chunks.push(coarse && (coarse[0].subarray(i0, i).includes(1) || coarse[1].subarray(j0, j).includes(1)) ? { ...block, coarse: true } : block);
    } else {
      i += 1;
      j += 1;
    }
  }
  return chunks;
}

/**
 * Past the trace's cap, the same minimal diff in linear space —
 * Myers' middle snake, divide and conquer (as diff-match-patch's `bisect`), O((N+M)·D) time and
 * O(N+M) memory. It replaced a single `replace` over the whole middle, which made the merge view
 * report one conflict for a file `git merge-file` merges cleanly (1 200 one-sided renames in a
 * 3 000-line file). Its alignment may differ from the trace's where several are equally short.
 */
function linearMarks(A: Int32Array, B: Int32Array, steps: number): [Uint8Array, Uint8Array, [Uint8Array, Uint8Array]] {
  const deleted = new Uint8Array(A.length);
  const inserted = new Uint8Array(B.length);
  // Lines of a part left whole because the budget ran out (the page says such a conflict is coarse).
  const coarse: [Uint8Array, Uint8Array] = [new Uint8Array(A.length), new Uint8Array(B.length)];
  // Two texts with no line in common are one block; said at once rather than searched for.
  const inA = new Set(A);
  if (!B.some((line) => inA.has(line))) return [deleted.fill(1), inserted.fill(1), coarse];
  const budget = { steps };
  const stack: [number, number, number, number][] = [[0, A.length, 0, B.length]];
  while (stack.length > 0) {
    let [a0, a1, b0, b1] = stack.pop() as [number, number, number, number];
    while (a0 < a1 && b0 < b1 && A[a0] === B[b0]) { a0 += 1; b0 += 1; }
    while (a0 < a1 && b0 < b1 && A[a1 - 1] === B[b1 - 1]) { a1 -= 1; b1 -= 1; }
    if (a0 === a1 || b0 === b1) {
      deleted.fill(1, a0, a1);
      inserted.fill(1, b0, b1);
      continue;
    }
    const split = middleSnake(A, B, a0, a1, b0, b1, budget);
    // No common line at all, or a split that would not shrink the problem: all of it changed.
    if (!split || (split[0] === a0 && split[1] === b0) || (split[0] === a1 && split[1] === b1)) {
      deleted.fill(1, a0, a1);
      inserted.fill(1, b0, b1);
      if (budget.steps < 0) {
        coarse[0].fill(1, a0, a1);
        coarse[1].fill(1, b0, b1);
      }
      continue;
    }
    stack.push([split[0], a1, split[1], b1], [a0, split[0], b0, split[1]]);
  }
  return [deleted, inserted, coarse];
}

/**
 * The linear search's bound, in diagonal steps across one `lineChunks` call: its cost is
 * O((N+M)·D), so two 100 000-line files that differ throughout would take about 10^10 steps.
 * Measured: 1 200 one-sided renames in 3 000 lines take 2.9 million (80 ms); 3 000 edits in 6 000
 * lines 220 ms; 20 000 lines with 5 000 spread edits 50 million (603 ms), all exact under the bound.
 * Past it each part not yet split is one block, flagged `coarse`: still an edit that rebuilds
 * the other side, and the merge page says such a conflict may hold unchanged lines.
 * A count rather than a deadline, so the
 * same files always align the same way.
 */
export const LINEAR_STEPS = 80_000_000;

/** Where a shortest edit path of `A[a0, a1)` against `B[b0, b1)` crosses its middle; null if none, or past the budget. */
function middleSnake(A: Int32Array, B: Int32Array, a0: number, a1: number, b0: number, b1: number, budget: { steps: number }): [number, number] | null {
  const n = a1 - a0;
  const m = b1 - b0;
  const max = Math.ceil((n + m) / 2);
  const offset = max;
  const length = 2 * max + 2;
  const v1 = new Int32Array(length).fill(-1);
  const v2 = new Int32Array(length).fill(-1);
  v1[offset + 1] = 0;
  v2[offset + 1] = 0;
  const delta = n - m;
  const front = delta % 2 !== 0;
  let k1start = 0;
  let k1end = 0;
  let k2start = 0;
  let k2end = 0;
  for (let d = 0; d < max; d += 1) {
    budget.steps -= 2 * d + 2;
    if (budget.steps < 0) return null;
    for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
      const i = offset + k1;
      let x1 = k1 === -d || (k1 !== d && (v1[i - 1] as number) < (v1[i + 1] as number)) ? v1[i + 1] as number : (v1[i - 1] as number) + 1;
      let y1 = x1 - k1;
      while (x1 < n && y1 < m && A[a0 + x1] === B[b0 + y1]) { x1 += 1; y1 += 1; }
      v1[i] = x1;
      if (x1 > n) k1end += 2;
      else if (y1 > m) k1start += 2;
      else if (front) {
        const j = offset + delta - k1;
        if (j >= 0 && j < length && v2[j] !== -1 && x1 >= n - (v2[j] as number)) return [a0 + x1, b0 + y1];
      }
    }
    for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
      const j = offset + k2;
      let x2 = k2 === -d || (k2 !== d && (v2[j - 1] as number) < (v2[j + 1] as number)) ? v2[j + 1] as number : (v2[j - 1] as number) + 1;
      let y2 = x2 - k2;
      while (x2 < n && y2 < m && A[a1 - 1 - x2] === B[b1 - 1 - y2]) { x2 += 1; y2 += 1; }
      v2[j] = x2;
      if (x2 > n) k2end += 2;
      else if (y2 > m) k2start += 2;
      else if (!front) {
        const i = offset + delta - k2;
        if (i >= 0 && i < length && v1[i] !== -1) {
          const x1 = v1[i] as number;
          const y1 = offset + x1 - i;
          if (x1 >= n - x2) return [a0 + x1, b0 + y1];
        }
      }
    }
  }
  return null;
}

function chunk(a0: number, a1: number, b0: number, b1: number): Chunk {
  const kind = a0 === a1 ? 'insert' : b0 === b1 ? 'delete' : 'replace';
  return { kind, a: [a0, a1], b: [b0, b1] };
}

/**
 * Where a line of one side lands on the other, for scrolling the panes together.
 *
 * Between chunks the sides move in step; inside a chunk the position is carried
 * proportionally, so a ten-line block against a two-line one does not jump. Fractional, so
 * a scroll position that sits between lines maps smoothly.
 */
export function mapLine(chunks: readonly Chunk[], line: number, from: 'a' | 'b'): number {
  const to = from === 'a' ? 'b' : 'a';
  let delta = 0;
  for (const block of chunks) {
    const [s0, s1] = block[from];
    const [t0, t1] = block[to];
    if (line < s0) break;
    if (line < s1 || (s0 === s1 && line === s0)) {
      const length = s1 - s0;
      return length === 0 ? t0 : t0 + ((line - s0) / length) * (t1 - t0);
    }
    delta = t1 - s1;
  }
  return line + delta;
}
