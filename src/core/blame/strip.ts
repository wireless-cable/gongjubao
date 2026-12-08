/**
 * A comparison's blame strip (REQ-BLM-032/033): between two neighbouring
 * sides, the left side's blame column, the link band, the right side's column. Which names are
 * drawn once, centred across the strip, and which in their own column against their text.
 *
 * Pure, so tier 1 holds the rules and the side-by-side diff and the three-pane compare draw the same
 * strip. The texts and colours of a name are `blameRows`' (`./columns`).
 */
import type { Chunk } from '../diff/align';
import type { LineBlame } from './revision';
import type { BlameColumn } from './columns';
import type { BlameToggleText } from './toggle';

/** What the strip reads of a line's blame: the page has its rows' commit only. */
export type StripLine = Pick<LineBlame, 'commit' | 'uncommitted'>;

/**
 * One line of one column. `shared`: a line of a run named once, centred (its band is straight
 * across the strip on the level rows, in its own column elsewhere); `own`: named in its own column
 * on the run's first line in view (`name`); `uncommitted`: *Not Committed Yet* the same way; a
 * `shared` line is named only when its run has no level row in view;
 * `blank`: no blame, or an uncommitted left line while the right side has blame (REQ-BLM-033).
 */
export interface StripCell {
  readonly kind: 'shared' | 'own' | 'uncommitted' | 'blank';
  readonly name: boolean;
}

/**
 * A shared run: equal lines that both sides blame to the same commit (the commit, not the author),
 * level on at least one row. Its name sits once, centred, at `label`: the first
 * row in view where a left line and a right line of the run are drawn at the same height, so a long
 * run keeps its name in view while it is; `null` when no level row is in view,
 * and then each side names it in its own column. Ranges are `[start, end)`, zero-based;
 * `leftLevel`/`rightLevel` the level rows, in view or not (the straight band).
 */
export interface CentredName {
  readonly commit: string;
  readonly label: { readonly top: number; readonly leftLine: number; readonly rightLine: number } | null;
  readonly left: readonly [number, number];
  readonly right: readonly [number, number];
  readonly leftLevel: readonly [number, number];
  readonly rightLevel: readonly [number, number];
}

/** `null` for a side with no blame (a conflict stage, the merge result): its column is left out. */
export interface Strip {
  readonly left: readonly StripCell[] | null;
  readonly right: readonly StripCell[] | null;
  readonly centred: readonly CentredName[];
}

/**
 * How far apart two tops may be and still be level: the diff keeps its sides level at the middle of
 * the view (REQ-DIF-053), not on whole pixels.
 */
export const LEVEL_PX = 0.5;

export interface StripInput {
  /** Each side's per-line blame (`null` a line with no blame), or `null`: the side has none. */
  readonly left: readonly (StripLine | null)[] | null;
  readonly right: readonly (StripLine | null)[] | null;
  /** The equal lines, `[left, right]`, ascending (`equalPairs`). */
  readonly pairs: readonly (readonly [number, number])[];
  /** Each line's drawn top in pixels (`undefined`: not drawn): tops within `LEVEL_PX` are level. */
  readonly leftTops: readonly (number | undefined)[];
  readonly rightTops: readonly (number | undefined)[];
  /** The lines in view on each side, `[first, end)`; every line when left out. */
  readonly leftShown?: readonly [number, number];
  readonly rightShown?: readonly [number, number];
}

/** The equal lines of two texts of `aLength` and `bLength` lines, from their changed blocks (`lineChunks`). */
export function equalPairs(chunks: readonly Chunk[], aLength: number, bLength: number): [number, number][] {
  const pairs: [number, number][] = [];
  let a = 0;
  let b = 0;
  for (const chunk of [...chunks, { a: [aLength, aLength], b: [bLength, bLength] } as const]) {
    while (a < chunk.a[0] && b < chunk.b[0]) pairs.push([a++, b++]);
    a = chunk.a[1];
    b = chunk.b[1];
  }
  return pairs;
}

const ALL: readonly [number, number] = [0, Number.POSITIVE_INFINITY];
const within = (line: number, [from, to]: readonly [number, number]) => line >= from && line < to;

export function blameStrip({ left, right, pairs, leftTops, rightTops, leftShown = ALL, rightShown = ALL }: StripInput): Strip {
  const committed = (line: StripLine | null | undefined): line is StripLine => !!line && !line.uncommitted;
  // Shared runs: consecutive equal pairs, both blamed, committed, the same commit.
  const runs: { commit: string; l0: number; l1: number; r0: number; r1: number }[] = [];
  if (left && right) {
    for (const [l, r] of pairs) {
      const a = left[l];
      const b = right[r];
      if (!committed(a) || !committed(b) || a.commit !== b.commit) continue;
      const last = runs.at(-1);
      if (last && last.commit === a.commit && last.l1 === l && last.r1 === r) { last.l1 += 1; last.r1 += 1; }
      else runs.push({ commit: a.commit, l0: l, l1: l + 1, r0: r, r1: r + 1 });
    }
  }
  const centred: CentredName[] = [];
  // The centred run each shared line belongs to.
  const sharedLeft = new Map<number, CentredName>();
  const sharedRight = new Map<number, CentredName>();
  for (const run of runs) {
    // Level: a left line and a right line of the run drawn at the same height (not necessarily a
    // pair), within `LEVEL_PX`. Both sides' tops ascend, so one walk finds them: an unchanged
    // 10 000-line file is one run. A line with no top (out of view) is level with nothing.
    const level: [number, number][] = [];
    let l = run.l0;
    let r = run.r0;
    while (l < run.l1 && r < run.r1) {
      const a = leftTops[l];
      const b = rightTops[r];
      if (a === undefined) { l += 1; continue; }
      if (b === undefined) { r += 1; continue; }
      if (Math.abs(a - b) <= LEVEL_PX) { level.push([l, r]); l += 1; r += 1; }
      else if (a < b) l += 1;
      else r += 1;
    }
    const first = level[0];
    const last = level.at(-1);
    if (!first || !last) continue;
    const seen = level.find(([l, r]) => within(l, leftShown) && within(r, rightShown));
    const entry: CentredName = {
      commit: run.commit,
      label: seen ? { top: leftTops[seen[0]] as number, leftLine: seen[0], rightLine: seen[1] } : null,
      left: [run.l0, run.l1], right: [run.r0, run.r1], leftLevel: [first[0], last[0] + 1], rightLevel: [first[1], last[1] + 1],
    };
    for (let l = run.l0; l < run.l1; l += 1) sharedLeft.set(l, entry);
    for (let r = run.r0; r < run.r1; r += 1) sharedRight.set(r, entry);
    centred.push(entry);
  }
  // Each side's own runs, against its own text. An uncommitted line reads Not Committed Yet in the
  // right column, or in the left one when the right side has no blame; otherwise it is blank.
  // A run is named on its first line in view (its first line when none is), so its name stays in
  // view while any of it is.
  const own = (lines: readonly (StripLine | null)[], shared: Map<number, CentredName>, showsUncommitted: boolean, shown: readonly [number, number]): StripCell[] => {
    const kind = (i: number): StripCell['kind'] => {
      const line = lines[i];
      if (shared.has(i)) return 'shared';
      if (!line || (line.uncommitted && !showsUncommitted)) return 'blank';
      return line.uncommitted ? 'uncommitted' : 'own';
    };
    const kinds = lines.map((_, i) => kind(i));
    const sameRun = (i: number, j: number) => kinds[i] === kinds[j] && lines[i]?.commit === lines[j]?.commit && shared.get(i) === shared.get(j);
    const cells: StripCell[] = kinds.map((k) => ({ kind: k, name: false }));
    for (let start = 0; start < lines.length;) {
      let end = start + 1;
      while (end < lines.length && sameRun(start, end)) end += 1;
      const k = kinds[start];
      const named = k === 'own' || k === 'uncommitted' || (k === 'shared' && shared.get(start)?.label === null);
      if (named) {
        const from = Math.max(start, shown[0]);
        const at = from < Math.min(end, shown[1]) ? from : start;
        cells[at] = { kind: k as StripCell['kind'], name: true };
      }
      start = end;
    }
    return cells;
  };
  return {
    left: left ? own(left, sharedLeft, right === null, leftShown) : null,
    right: right ? own(right, sharedRight, true, rightShown) : null,
    centred,
  };
}

/** The shortest a name is cut to, with an ellipsis, before the text columns give up width (REQ-BLM-032). */
export const MIN_NAME = 8;

/** The most of the diff's width the strip takes before its names are cut. */
export const STRIP_SHARE = 0.3;

/**
 * A blame column's width in characters (REQ-BLM-032): the strip takes what its
 * labels need (`full`, a column's natural width with the date; `names` without it), at most
 * `STRIP_SHARE` of the diff's width (`diff`, with the link `band` between the columns, each column's
 * `padding` and the editor's `charWidth`, all in pixels). Past that the date goes (it stays in the
 * hover), then names are cut with an ellipsis down to `MIN_NAME`, and only then does the strip pass
 * the share and the text columns narrow. A centred name spans the whole strip, so it is cut last.
 * `least` is the narrowest the column goes: a column that reads Not Committed Yet keeps the words
 * *Not Committed* whole.
 */
export function stripFit({ diff, band, charWidth, padding }: { diff: number; band: number; charWidth: number; padding: number },
  full: number, names: number, least = MIN_NAME): { dates: boolean; width: number } {
  const room = Math.floor(((diff * STRIP_SHARE - band) / 2 - padding) / charWidth);
  if (full <= room) return { dates: true, width: full };
  // The floor is how far a name is cut, not a width: names shorter than it keep their own.
  return { dates: false, width: Math.max(Math.min(names, least), Math.min(names, room)) };
}

/** A copy arrow's width at each edge of the link band (`.side-by-side-arrow`), and the room names keep from it (REQ-BLM-032). */
export const ARROW_PX = 18;
export const ARROW_CLEAR_PX = 4;

/**
 * Where a centred name may sit on a row of the strip (`left` column, link `band`, `right` column,
 * in pixels), `[from, to)`: the whole strip, or, when the row carries a copy arrow at the band's left
 * (`a`) or right (`b`) edge, the widest stretch that keeps `ARROW_CLEAR_PX` from it.
 */
export function centredRoom(left: number, band: number, right: number, arrows: { readonly a: boolean; readonly b: boolean }): [number, number] {
  const blocked: [number, number][] = [];
  if (arrows.a) blocked.push([left - ARROW_CLEAR_PX, left + ARROW_PX + ARROW_CLEAR_PX]);
  if (arrows.b) blocked.push([left + band - ARROW_PX - ARROW_CLEAR_PX, left + band + ARROW_CLEAR_PX]);
  const free: [number, number][] = [];
  let from = 0;
  for (const [start, end] of blocked) {
    free.push([from, Math.max(from, start)]);
    from = Math.max(from, end);
  }
  free.push([from, left + band + right]);
  return free.reduce((best, each) => (each[1] - each[0] > best[1] - best[0] ? each : best));
}

/**
 * REQ-BLM-032: what the blame key does on the caret's line — the
 * commit it opens and what the page's live region says, or why it opens nothing. `column` is that
 * side's blame, `null` while blame is off.
 */
export function caretCommit(column: BlameColumn | undefined | null, line: number, words: BlameToggleText): { commit?: string; say: string } {
  if (column === null) return { say: words.off };
  if (!column || 'why' in column) return { say: words.sideNone };
  const row = column.rows[line];
  if (row?.u) return { say: words.notCommittedHover };
  // A committed line with no blame (a shallow clone's cut): the column's reason.
  if (!row?.k) return { say: column.note ?? words.lineNone };
  // The hover's lines, as `blameRows` writes them: the commit, "author <email>", the local date and
  // time, the subject.
  const [, who = '', when = '', ...subject] = row.h.split('\n');
  const parts = [who.replace(/ <[^>]*>$/, ''), when, subject.join(' ')];
  return { commit: row.k, say: words.readOut.replace(/\{(\d)\}/g, (_, index: string) => parts[Number(index)] ?? '') };
}

/**
 * REQ-BLM-034: a view's blame asks, of which only the newest may answer. A change of options (the ignore-revs
 * file, the session list) asks again while an earlier ask may still run; settling after it, the earlier one would
 * put back the strip from before the change, and nothing would ask again. An ask a newer one overtook answers
 * `undefined`.
 */
export function newestOnly(): <T>(work: () => Promise<T>) => Promise<T | undefined> {
  let asked = 0;
  return async (work) => {
    const ask = ++asked;
    const value = await work();
    return ask === asked ? value : undefined;
  };
}
