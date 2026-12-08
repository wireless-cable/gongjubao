/**
 * REQ-DIF-103: staging blocks and lines by checkbox in the diff opened from
 * the Commit view, HEAD on the left and the working tree on the right.
 *
 * A block (a chunk of HEAD → working tree) is made of **units**: unit i takes HEAD's line i of the
 * block out and puts the working tree's line i in. Past the shorter side a unit only adds (more
 * working-tree lines) or only removes (more HEAD lines: the deleted lines, whose box sits on their
 * row). Checked, the unit's working-tree line is in the index; unchecked, its HEAD line is.
 *
 * The index is never rebuilt from HEAD as a whole: only the stretch of it a touched block covers is
 * replaced, so what is staged elsewhere (even something the working tree no longer has) stays.
 */
import { lineChunks, type Chunk } from './align';

export interface StageBlock {
  /** Per unit: whether the index holds the working tree's side of it. */
  readonly staged: readonly boolean[];
  /**
   * The index holds something in this block that no choice of boxes gives (staged, then edited
   * again): partly checked, and checking it stages what is seen, over what the index had.
   */
  readonly differently: boolean;
}

/** How many units a block has: its longer side. */
export function unitsOf(chunk: Chunk): number {
  return Math.max(chunk.a[1] - chunk.a[0], chunk.b[1] - chunk.b[0]);
}

/** The block's box: ✓ when every unit is staged, empty when none is, – otherwise or when staged differently. */
export function boxState(block: StageBlock): 'on' | 'off' | 'mixed' {
  if (block.differently) return 'mixed';
  if (block.staged.every(Boolean)) return 'on';
  return block.staged.some(Boolean) ? 'mixed' : 'off';
}

/** What a unit puts in the index, checked or not: a line, or nothing. */
function unitLine(chunk: Chunk, head: readonly string[], work: readonly string[], unit: number, checked: boolean): string | undefined {
  if (checked) return unit < chunk.b[1] - chunk.b[0] ? work[chunk.b[0] + unit] : undefined;
  return unit < chunk.a[1] - chunk.a[0] ? head[chunk.a[0] + unit] : undefined;
}

/**
 * Blocks whose stretches of the index cannot be told apart, with the HEAD range and the index range
 * they cover together. One block alone is the usual case; an index change that straddles two blocks
 * joins them.
 */
interface Group {
  readonly blocks: number[];
  readonly head: [number, number];
  readonly index: [number, number];
}

function groups(head: readonly string[], index: readonly string[], chunks: readonly Chunk[]): Group[] {
  const staged = lineChunks(head, index);
  // HEAD ranges, each widened by the index changes that touch it (an insertion at either edge counts).
  const touches = (h: Chunk, s: number, e: number) =>
    (h.a[0] < e && h.a[1] > s) || (h.a[0] >= s && h.a[0] <= e && h.a[1] <= e) || (h.a[0] <= s && h.a[1] >= e);
  const ranges = chunks.map((chunk, at) => {
    let [s, e] = [chunk.a[0], chunk.a[1]];
    for (let moved = true; moved;) {
      moved = false;
      for (const h of staged) {
        if (!touches(h, s, e)) continue;
        const [ns, ne] = [Math.min(s, h.a[0]), Math.max(e, h.a[1])];
        if (ns !== s || ne !== e) [s, e, moved] = [ns, ne, true];
      }
    }
    return { blocks: [at], s, e };
  });
  // Overlapping or touching ranges are one group, so no two groups claim the same index lines.
  const merged: { blocks: number[]; s: number; e: number }[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.s <= last.e) {
      last.blocks.push(...range.blocks);
      last.e = Math.max(last.e, range.e);
    } else merged.push({ ...range, blocks: [...range.blocks] });
  }
  const delta = (h: Chunk) => (h.b[1] - h.b[0]) - (h.a[1] - h.a[0]);
  return merged.map(({ blocks, s, e }) => {
    const from = s + staged.filter((h) => h.a[0] < s).reduce((sum, h) => sum + delta(h), 0);
    const inside = staged.filter((h) => h.a[0] >= s && h.a[1] <= e);
    return { blocks, head: [s, e], index: [from, from + (e - s) + inside.reduce((sum, h) => sum + delta(h), 0)] };
  });
}

/** The lines a group puts in the index for the given choice per block, HEAD's lines between its blocks. */
function groupLines(group: Group, head: readonly string[], work: readonly string[], chunks: readonly Chunk[], choice: (block: number) => readonly boolean[]): string[] {
  const out: string[] = [];
  let at = group.head[0];
  for (const block of group.blocks) {
    const chunk = chunks[block] as Chunk;
    out.push(...head.slice(at, chunk.a[0]));
    const checked = choice(block);
    for (let unit = 0; unit < unitsOf(chunk); unit++) {
      const line = unitLine(chunk, head, work, unit, checked[unit] === true);
      if (line !== undefined) out.push(line);
    }
    at = chunk.a[1];
  }
  out.push(...head.slice(at, group.head[1]));
  return out;
}

/** Which units of one block give exactly `segment`; null when no choice does. */
function readBlock(chunk: Chunk, head: readonly string[], work: readonly string[], segment: readonly string[]): boolean[] | null {
  const units = unitsOf(chunk);
  // reach[i][p]: units i… can produce segment p… ; filled from the end.
  const reach = Array.from({ length: units + 1 }, () => new Array<boolean>(segment.length + 1).fill(false));
  (reach[units] as boolean[])[segment.length] = true;
  const step = (unit: number, p: number, checked: boolean): number | null => {
    const line = unitLine(chunk, head, work, unit, checked);
    if (line === undefined) return p;
    return segment[p] === line ? p + 1 : null;
  };
  for (let unit = units - 1; unit >= 0; unit--) {
    for (let p = segment.length; p >= 0; p--) {
      const next = (row: boolean[], q: number | null) => q !== null && row[q] === true;
      const row = reach[unit + 1] as boolean[];
      (reach[unit] as boolean[])[p] = next(row, step(unit, p, true)) || next(row, step(unit, p, false));
    }
  }
  if (!(reach[0] as boolean[])[0]) return null;
  const staged: boolean[] = [];
  let p = 0;
  for (let unit = 0; unit < units; unit++) {
    const row = reach[unit + 1] as boolean[];
    const on = step(unit, p, true);
    // Checked first: where both read the same, the line is in the index either way.
    if (on !== null && row[on]) [staged[unit], p] = [true, on];
    else [staged[unit], p] = [false, step(unit, p, false) as number];
  }
  return staged;
}

/** REQ-DIF-103: each block's boxes as the index has them. */
export function stageBlocks(head: readonly string[], index: readonly string[], work: readonly string[], chunks: readonly Chunk[]): StageBlock[] {
  const out: StageBlock[] = chunks.map((chunk) => ({ staged: new Array<boolean>(unitsOf(chunk)).fill(false), differently: true }));
  for (const group of groups(head, index, chunks)) {
    const segment = index.slice(group.index[0], group.index[1]);
    const only = group.blocks.length === 1 ? group.blocks[0] as number : undefined;
    if (only === undefined) continue;
    const chunk = chunks[only] as Chunk;
    // The block's own stretch, without the HEAD lines the group took in around it.
    const before = chunk.a[0] - group.head[0];
    const after = group.head[1] - chunk.a[1];
    const fits = segment.slice(0, before).every((line, i) => line === head[group.head[0] + i])
      && segment.slice(segment.length - after).every((line, i) => line === head[chunk.a[1] + i]);
    const staged = fits ? readBlock(chunk, head, work, segment.slice(before, segment.length - after)) : null;
    if (staged) out[only] = { staged, differently: false };
  }
  return out;
}

/**
 * REQ-DIF-103: the index's lines with the chosen blocks' boxes written in. A block not in `chosen`
 * keeps the index's own text, unless it shares a group with one that is (then it is written as its
 * boxes read). The result goes to the index through the comparison's `setIndex`.
 */
export function stagedIndex(
  head: readonly string[], index: readonly string[], work: readonly string[], chunks: readonly Chunk[],
  chosen: ReadonlyMap<number, readonly boolean[]>,
): string[] {
  const read = stageBlocks(head, index, work, chunks);
  const out: string[] = [];
  let at = 0;
  for (const group of groups(head, index, chunks)) {
    if (!group.blocks.some((block) => chosen.has(block))) continue;
    out.push(...index.slice(at, group.index[0]));
    out.push(...groupLines(group, head, work, chunks, (block) => chosen.get(block) ?? (read[block] as StageBlock).staged));
    at = group.index[1];
  }
  out.push(...index.slice(at));
  return out;
}

/**
 * The working tree column can hold unsaved edits, and only saved text is
 * staged. Each pending choice, made on a block of what is shown, is carried onto the same block of
 * the saved text: the same HEAD lines and the same working-tree lines. A block with no such twin has
 * unsaved edits and is `held` (the page says "Save to stage your edits").
 */
export function savedChoices(
  head: readonly string[], shown: readonly string[], saved: readonly string[], chunks: readonly Chunk[],
  pending: ReadonlyMap<number, readonly boolean[]>,
): { chosen: Map<number, readonly boolean[]>; chunks: Chunk[]; held: number } {
  const onDisk = lineChunks(head, saved);
  const chosen = new Map<number, readonly boolean[]>();
  let held = 0;
  for (const [at, choice] of pending) {
    const chunk = chunks[at];
    const twin = chunk === undefined ? -1 : onDisk.findIndex((other) =>
      other.a[0] === chunk.a[0] && other.a[1] === chunk.a[1] && other.b[1] - other.b[0] === chunk.b[1] - chunk.b[0]
      && saved.slice(other.b[0], other.b[1]).every((line, i) => line === shown[chunk.b[0] + i]));
    if (twin < 0) held += 1;
    else chosen.set(twin, choice);
  }
  return { chosen, chunks: onDisk, held };
}
