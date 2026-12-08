/**
 * The merge view (REQ-CNF-040…043): a three-way merge of the index stages, and the
 * take/deny decisions on each conflict.
 *
 * Pure. The sides and the base are the index stages (`:2` ours, `:1` base, `:3` theirs), never the
 * working file's markers (REQ-CNF-040's constraint), so the file's conflict style changes nothing.
 * The merge is a line diff3 over the Myers diff: equal regions, changes made on one side only
 * (taken automatically: the merged text opens already merged), and real conflicts, where both sides
 * changed the same base lines differently.
 *
 * The take/deny decisions live in the merged editor's state (`webview/merge-state.ts`), where
 * undo covers them with the typing.
 */

import { lineChunks, MAX_CELLS, LINEAR_STEPS } from '../diff/align';
import { parseConflicts, strayMarkerLines } from './markers';

export type Side = 'ours' | 'theirs';
export type Decision = 'take' | 'deny';

/** A run of the merged file: unchanged, changed on one side (or identically on both), or a conflict. */
export type Segment =
  | { readonly kind: 'same'; readonly lines: readonly string[] }
  | { readonly kind: 'ours' | 'theirs' | 'both'; readonly base: readonly string[]; readonly ours: readonly string[]; readonly theirs: readonly string[] }
  | { readonly kind: 'conflict'; readonly base: readonly string[]; readonly ours: readonly string[]; readonly theirs: readonly string[];
      /** A side's diff stopped at its bound here, so the conflict may be larger than git's. */
      readonly coarse?: true };

interface Hunk { readonly from: number; readonly to: number; readonly lines: readonly string[]; readonly side: Side; readonly coarse?: true }

function hunks(base: readonly string[], side: readonly string[], name: Side, steps: number): Hunk[] {
  return lineChunks(base, side, MAX_CELLS, steps).map((chunk) => ({
    from: chunk.a[0], to: chunk.a[1], lines: side.slice(chunk.b[0], chunk.b[1]), side: name, ...(chunk.coarse ? { coarse: true as const } : {}),
  }));
}

/** `base[from, to)` with one side's hunks inside it applied. */
function applied(base: readonly string[], from: number, to: number, own: readonly Hunk[]): string[] {
  const out: string[] = [];
  let at = from;
  for (const hunk of own) {
    out.push(...base.slice(at, hunk.from), ...hunk.lines);
    at = hunk.to;
  }
  out.push(...base.slice(at, to));
  return out;
}

const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((line, index) => line === b[index]);

/**
 * The three-way merge of `base`, `ours` and `theirs`, as segments in file order.
 *
 * Changes from the two sides that overlap — or touch, at the same base line — form one group (the
 * safe direction: two edits at one place are a decision, not something to splice silently); a group
 * changed by one side only, or identically by both, merges by itself; anything else is a conflict.
 */
export function merge3(base: readonly string[], ours: readonly string[], theirs: readonly string[], steps = LINEAR_STEPS): Segment[] {
  const all = [...hunks(base, ours, 'ours', steps), ...hunks(base, theirs, 'theirs', steps)].sort((a, b) => a.from - b.from || a.to - b.to);
  const segments: Segment[] = [];
  let at = 0;
  for (let index = 0; index < all.length;) {
    const group = [all[index]!];
    let from = all[index]!.from;
    let to = all[index]!.to;
    index += 1;
    while (index < all.length && all[index]!.from <= to) {
      const next = all[index]!;
      group.push(next);
      from = Math.min(from, next.from);
      to = Math.max(to, next.to);
      index += 1;
    }
    if (from > at) segments.push({ kind: 'same', lines: base.slice(at, from) });
    const mine = group.filter((hunk) => hunk.side === 'ours');
    const yours = group.filter((hunk) => hunk.side === 'theirs');
    const oursText = applied(base, from, to, mine);
    const theirsText = applied(base, from, to, yours);
    const baseText = base.slice(from, to);
    const kind = yours.length === 0 ? 'ours' : mine.length === 0 ? 'theirs' : same(oursText, theirsText) ? 'both' : 'conflict';
    segments.push(kind === 'conflict' && group.some((hunk) => hunk.coarse)
      ? { kind, base: baseText, ours: oursText, theirs: theirsText, coarse: true }
      : { kind, base: baseText, ours: oursText, theirs: theirsText });
    at = to;
  }
  if (at < base.length) segments.push({ kind: 'same', lines: base.slice(at) });
  return segments;
}

/** One conflict: its two sides' lines and where they sit in each side's text (0-based lines). */
export interface ConflictInfo {
  readonly ours: readonly string[];
  readonly theirs: readonly string[];
  readonly range: Record<Side, [number, number]>;
  /** Its base lines' range in the base text (Base's change map); empty when both sides only add. */
  readonly baseRange: [number, number];
  /** The file was too different to align line by line here (`LINEAR_STEPS`). */
  readonly coarse?: true;
}

export interface Box {
  readonly n: number;
  /** The base text's range in the merged document; `from === to` when it has none, and also over one empty line. */
  readonly from: number;
  readonly to: number;
  /** How many lines the range covers (the taken text's once resolved): 0 or 1 where `from === to` cannot say. */
  readonly lines: number;
  /**
   * A box over no lines that sits after the last line: at the document's end, as is one before an empty
   * last line (the final newline's), which this tells apart. It stays at the end through every change.
   */
  readonly past?: true;
  /**
   * A box past the end of a text with no line at all: a file of conflicts only, the others decided to
   * nothing. The empty text is also one empty line, which a box past the end comes after; this one has none before it.
   */
  readonly bare?: true;
  readonly ours: Decision | null;
  readonly theirs: Decision | null;
  readonly order: readonly Side[];
  readonly resolved: boolean;
}

export interface MergeModel { readonly text: string; readonly lineBreak: '\n' | '\r\n'; readonly infos: readonly ConflictInfo[]; readonly boxes: readonly Box[] }

/** The merged text from the three stages, and a box over each conflict's base text. */
export function mergeModel(stages: { base: string; ours: string; theirs: string }, steps = LINEAR_STEPS): MergeModel {
  const { lineBreak, infos, lines, spans } = layout(stages, steps);
  return finish(lines, spans.map(([first, count], n) => [first, count, n]), infos, lineBreak);
}

/**
 * REQ-CNF-047: the merge view resumed from a file its Save wrote. That Save writes each open
 * conflict as git's markers (`savedText`) and everything else as the merged text stood; here each marker block
 * is matched, in order, to the conflict of `stages` with the same two sides, and becomes that conflict's open
 * box over its base text again, while the rest of the file — the conflicts already decided, the typing — is
 * the merged text as saved. `null` when the file is not such a save: no marker block at all (the user resolved
 * the rest by hand, or an older Save kept the base text), or a block that matches no conflict of these stages
 * (edited by hand inside its markers, or the stages changed since); the caller then asks as before.
 */
export function resumeModel(stages: { base: string; ours: string; theirs: string }, file: string, steps = LINEAR_STEPS, markerSize = 7): MergeModel | null {
  const lines = file.split(/\r?\n/);
  const chunks = parseConflicts(lines.join('\n'), markerSize);
  if (chunks.length === 0) return null;
  const { lineBreak, infos, lines: merged, spans } = layout(stages, steps);
  const out: string[] = [];
  const open: [number, number, number][] = [];
  let at = 0;
  let next = 0;
  for (const chunk of chunks) {
    let n = next;
    while (n < infos.length && !(same(chunk.ours, infos[n]!.ours) && same(chunk.theirs, infos[n]!.theirs))) n += 1;
    if (n === infos.length) return null;
    const [first, count] = spans[n]!;
    out.push(...lines.slice(at, chunk.start));
    open.push([out.length, count, n]);
    out.push(...merged.slice(first, first + count));
    at = chunk.end + 1;
    next = n + 1;
  }
  out.push(...lines.slice(at));
  // A half-edited block: a block that lost a marker line (its `<<<<<<<` deleted) is not a block found above, and its
  // other marker lines would be taken for merged text, the conflict for resolved by hand. Not resumed: the view asks.
  if (strayMarkerLines(out.join('\n'), stages, markerSize).length > 0) return null;
  return finish(out, open, infos, lineBreak);
}

/** The three-way merge laid out as lines: the merged lines, and each conflict's base span `[first line, count]`. */
function layout(stages: { base: string; ours: string; theirs: string }, steps: number) {
  // The file's own line break, so Save writes it back; the final newline stays as a last empty line.
  // ponytail: one break per file — a file mixing \n and \r\n is saved with the one its sides use most.
  const crlf = [stages.ours, stages.theirs, stages.base].join('').split('\r\n').length - 1;
  const lf = [stages.ours, stages.theirs, stages.base].join('').split('\n').length - 1 - crlf;
  const lineBreak = crlf > lf ? '\r\n' : '\n';
  const split = (text: string) => text.split(/\r?\n/);
  const segments = merge3(split(stages.base), split(stages.ours), split(stages.theirs), steps);
  const infos: ConflictInfo[] = [];
  const lines: string[] = [];
  const spans: [number, number][] = [];
  const at: Record<Side | 'base', number> = { ours: 0, theirs: 0, base: 0 };
  for (const segment of segments) {
    if (segment.kind === 'same') {
      lines.push(...segment.lines);
      at.ours += segment.lines.length;
      at.theirs += segment.lines.length;
      at.base += segment.lines.length;
      continue;
    }
    if (segment.kind === 'conflict') {
      infos.push({ ours: segment.ours, theirs: segment.theirs, range: { ours: [at.ours, at.ours + segment.ours.length], theirs: [at.theirs, at.theirs + segment.theirs.length] },
        baseRange: [at.base, at.base + segment.base.length], ...(segment.coarse ? { coarse: true as const } : {}) });
      spans.push([lines.length, segment.base.length]);
      lines.push(...segment.base);
    } else {
      lines.push(...(segment.kind === 'theirs' ? segment.theirs : segment.ours));
    }
    at.ours += segment.ours.length;
    at.theirs += segment.theirs.length;
    at.base += segment.base.length;
  }
  return { lineBreak: lineBreak as '\n' | '\r\n', infos, lines, spans };
}

/** The model of `lines` with an open box over each `[first line, count, conflict]` of `spans`. */
function finish(lines: readonly string[], spans: readonly (readonly [number, number, number])[], infos: readonly ConflictInfo[], lineBreak: '\n' | '\r\n'): MergeModel {
  const text = lines.join(lineBreak);
  // Box positions in CodeMirror's coordinates, where every line break is one character whatever the
  // file's separator (counting \r\n as two put every box below line 1 over the wrong text).
  const offsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + 1;
  }
  const boxes = spans.map(([first, count, n]): Box => {
    // Past the last line (a file with no final newline): the document's end, in the same coordinates.
    const from = offsets[first] ?? Math.max(0, offset - 1);
    const to = count === 0 ? from : (offsets[first + count - 1] ?? 0) + (lines[first + count - 1] ?? '').length;
    return { n, from, to, lines: count, ...(count === 0 && first >= lines.length ? { past: true as const, ...(lines.length === 0 ? { bare: true as const } : {}) } : {}), ours: null, theirs: null, order: [], resolved: false };
  });
  return { text, lineBreak, infos, boxes };
}
