/**
 * Building a patch containing only the selected hunks and lines
 * (REQ-CMT-030, REQ-CMT-031).
 *
 * The rules that make a partial patch valid are not obvious, and getting one wrong
 * produces a patch git rejects — or worse, one it accepts that stages the wrong thing:
 *
 *   an *added* line that is not selected is dropped, because it must not reach the index;
 *   a *removed* line that is not selected becomes context, because the line stays;
 *   context is always kept, on both sides.
 *
 * The counts then follow from what survived, and each hunk's new-side start has to be
 * shifted by the net effect of the hunks before it — the old side is the index as it is
 * now, the new side is the index as it will be.
 */

import { countLines, parsePatch, type FilePatch, type Hunk, type PatchLine } from './parse';

/** Which parts of a file to include. Absent means the whole hunk is included. */
export interface Selection {
  /** Hunk indices to include. */
  hunks: ReadonlySet<number>;
  /** `hunkIndex:lineIndex` for line-level inclusion within a partially selected hunk. */
  lines?: ReadonlySet<string>;
}

const isSelectedLine = (selection: Selection, hunk: Hunk, line: PatchLine): boolean => {
  // With no line-level selection, every line of an included hunk is included.
  if (!selection.lines) return true;
  return selection.lines.has(`${hunk.index}:${line.index}`);
};

/**
 * A selection that cannot be expressed exactly as a patch: part of a change that has
 * no line on the other side to pair with. The caller says so instead of staging something else.
 */
export class PartialSelectionRefused extends Error {
  constructor() {
    super('select the whole change');
  }
}

interface Emitted { line: PatchLine; marker: PatchLine | undefined }

/**
 * Rewrite one hunk to contain only the selected lines.
 *
 * Returns `null` when nothing of substance survived — a hunk of pure context changes
 * nothing and git rejects an empty one.
 *
 * **Run by run, pair by pair.** Inside a run of consecutive changed
 * lines the n-th removed line pairs with the n-th added line: one line replaced by another. A
 * partial selection is taken as whole pairs — a chosen line brings its partner — and each chosen
 * pair is written where it stands, so `B` replaces `b` in place; an unchosen pair stays as the side
 * the patch is applied to has it (context). A line with no partner (more removed than added, or
 * the reverse) can only go with its whole run; choosing it alone throws `PartialSelectionRefused`.
 * A run with no pairs at all (a pure insertion or deletion) is chosen line by line, which is exact.
 * An unselected removed line is not simply made context wherever it sits: then staging `B` of
 * `b c` → `B C` writes `B` after `c`, and the `\ No newline` handling stages lines nobody chose.
 *
 * Applied forward (`apply`, `apply --cached`) the patch is matched against its old side, so an
 * unchosen pair is its removed line as context; applied in reverse (`--reverse`: unstage, roll
 * back) against its new side, so it is the added line. A `\ No newline` marker is kept only on a
 * line that still ends its side.
 */
export function projectHunk(hunk: Hunk, selection: Selection, reverse = false): PatchLine[] | null {
  const out: Emitted[] = [];
  let substantive = 0;
  const lines = hunk.lines;

  for (let at = 0; at < lines.length;) {
    const line = lines[at]!;
    if (line.kind === 'context') {
      out.push({ line, marker: lines[at + 1]?.kind === 'no-newline' ? lines[at + 1] : undefined });
      at += lines[at + 1]?.kind === 'no-newline' ? 2 : 1;
      continue;
    }
    if (line.kind === 'no-newline') {
      at += 1;
      continue;
    }
    // One run: every changed line up to the next context line, with its own marker flag.
    const removed: Emitted[] = [];
    const added: Emitted[] = [];
    while (at < lines.length && lines[at]!.kind !== 'context') {
      const each = lines[at]!;
      if (each.kind === 'no-newline') {
        at += 1;
        continue;
      }
      const entry = { line: each, marker: lines[at + 1]?.kind === 'no-newline' ? lines[at + 1] : undefined };
      (each.kind === 'removed' ? removed : added).push(entry);
      at += 1;
    }
    const chosen = (entry: Emitted) => isSelectedLine(selection, hunk, entry.line);
    const all = [...removed, ...added];
    const picked = all.filter(chosen).length;
    if (picked === all.length) {
      out.push(...removed, ...added);
      substantive += all.length;
      continue;
    }
    const pairs = Math.min(removed.length, added.length);
    if (pairs === 0) {
      // A pure insertion or deletion: no line replaces another, so any subset is exact
      // (REQ-DIF-049 stages two of five added lines). A chosen line goes as it is; an unchosen
      // one on the side the patch is matched against stays as context, the other is dropped.
      for (const entry of all) {
        if (chosen(entry)) {
          out.push(entry);
          substantive += 1;
        } else if (entry.line.kind === (reverse ? 'added' : 'removed')) {
          out.push({ line: { ...entry.line, kind: 'context' }, marker: entry.marker });
        }
      }
      continue;
    }
    const unpaired = [...removed.slice(pairs), ...added.slice(pairs)];
    if (picked > 0 && unpaired.some(chosen)) throw new PartialSelectionRefused();
    const pairChosen = (i: number) => chosen(removed[i]!) || chosen(added[i]!);
    // The side the patch is matched against keeps every line; its unchosen ones are context.
    const own = reverse ? added : removed;
    for (let i = 0; i < own.length; i += 1) {
      if (i < pairs && pairChosen(i)) {
        out.push(removed[i]!, added[i]!);
        substantive += 2;
      } else {
        out.push({ line: { ...own[i]!.line, kind: 'context' }, marker: own[i]!.marker });
      }
    }
  }

  if (substantive === 0) return null;
  // A marker only on the line that still ends its side: old is context and removed lines, new is
  // context and added lines.
  const lastOf = (kinds: readonly string[]): number => {
    for (let index = out.length - 1; index >= 0; index -= 1) if (kinds.includes(out[index]!.line.kind)) return index;
    return -1;
  };
  const lastOld = lastOf(['context', 'removed']);
  const lastNew = lastOf(['context', 'added']);
  const result: PatchLine[] = [];
  for (const [index, each] of out.entries()) {
    result.push(each.line);
    const ends = each.line.kind === 'context' ? index === lastOld && index === lastNew
      : each.line.kind === 'removed' ? index === lastOld : index === lastNew;
    if (each.marker && ends) result.push(each.marker);
  }
  return result;
}

/**
 * Build a patch for one file.
 *
 * Returns `null` when nothing was selected, so a caller can skip the file rather than
 * hand git an empty patch.
 */
export function buildFilePatch(file: FilePatch, selection: Selection, reverse = false): string | null {
  if (file.binary) {
    // A binary file has no hunks to choose between: it is all or nothing, and a partial
    // selection cannot be expressed. What stood here was
    // `selection.hunks.size > 0 ? null : null` — a condition whose branches were the
    // same answer, which reads as though the selection were consulted.
    return null;
  }

  const chunks: string[] = [];
  // The new side drifts from the old as earlier hunks add or remove lines.
  let offset = 0;

  for (const hunk of file.hunks) {
    if (!selection.hunks.has(hunk.index)) continue;

    const lines = projectHunk(hunk, selection, reverse);
    if (lines === null) continue;

    const counts = countLines(lines);
    if (reverse) {
      // Applied in reverse, the new side is the file as it is, so its numbers are exact and the
      // old side is the one that drifts.
      const oldStart = counts.old === 0 ? hunk.newStart - offset : Math.max(1, hunk.newStart - offset);
      offset += counts.new - counts.old;
      chunks.push(`@@ -${range(oldStart, counts.old)} +${range(hunk.newStart, counts.new)} @@${hunk.heading}`, ...lines.map(render));
      continue;
    }
    // **A side with lines in it cannot start at zero.** `0` is git's spelling for "this side
    // is empty", so a created file — whose old side is `-0,0` — would otherwise come out as
    // `+0,2` from `oldStart + offset`. Measured: `git apply` accepts that and produces the
    // right file, so this is git's spelling rather than a patch git rejects; but `range`
    // below says it emits the shapes git emits, and `git diff` writes `@@ -0,0 +1,2 @@` for
    // exactly this case. A consumer stricter than `git apply` is the risk this closes.
    const newStart = counts.new === 0 ? hunk.oldStart + offset : Math.max(1, hunk.oldStart + offset);
    offset += counts.new - counts.old;

    chunks.push(
      `@@ -${range(hunk.oldStart, counts.old)} +${range(newStart, counts.new)} @@${hunk.heading}`,
      ...lines.map(render),
    );
  }

  if (chunks.length === 0) return null;
  return [...file.header, ...chunks, ''].join('\n');
}

/**
 * `-1,0` for an empty side, and the count omitted when it is 1 — the shapes git itself
 * emits, and the ones `git apply` expects back.
 */
function range(start: number, count: number): string {
  if (count === 0) return `${Math.max(0, start - 1)},0`;
  return count === 1 ? `${start}` : `${start},${count}`;
}

function render(line: PatchLine): string {
  switch (line.kind) {
    case 'added':
      return `+${line.text}`;
    case 'removed':
      return `-${line.text}`;
    case 'no-newline':
      return line.text;
    default:
      return ` ${line.text}`;
  }
}

/** One patch for every selected file, ready for `git apply --cached`. */
export function buildPatch(files: readonly FilePatch[], selections: ReadonlyMap<string, Selection>, reverse = false): string {
  const parts: string[] = [];
  for (const file of files) {
    const selection = selections.get(file.newPath);
    if (!selection) continue;
    const patch = buildFilePatch(file, selection, reverse);
    if (patch !== null) parts.push(patch);
  }
  return parts.join('');
}

/**
 * Which hunks and lines an editor selection covers (REQ-CMT-030, REQ-CMT-031).
 *
 * The editor shows the working-tree file, so its line numbers are the diff's *new* side.
 * A removed line has no new-side number of its own; it is anchored where it sat, and is
 * taken when the selection covers that position — otherwise deleting a line could never
 * be staged from the editor at all.
 *
 * @param ranges 1-based, inclusive line ranges as the editor reports them.
 * @param side which side's numbering the ranges use: `new` (the default, the working-tree file
 *   or a diff's right pane) or `old` (a diff's left pane). In `old`, an added line is the one
 *   anchored where it would sit, as a removed line is in `new`.
 */
export function selectionFromRanges(
  file: FilePatch,
  ranges: ReadonlyArray<{ start: number; end: number }>,
  side: 'new' | 'old' = 'new',
): Selection {
  const hunks = new Set<number>();
  const lines = new Set<string>();
  const covers = (line: number): boolean =>
    ranges.some((range) => line >= range.start && line <= range.end);

  // The side the ranges number, and the kind of line that has a number there; the other kind
  // is anchored at the position it would occupy.
  const own = side === 'new' ? 'added' : 'removed';
  for (const hunk of file.hunks) {
    let at = side === 'new' ? hunk.newStart : hunk.oldStart;
    let touched = false;

    for (const line of hunk.lines) {
      if (line.kind === 'context') {
        at += 1;
        continue;
      }
      if (line.kind === 'no-newline') continue;

      if (line.kind === own) {
        if (covers(at)) {
          lines.add(`${hunk.index}:${line.index}`);
          touched = true;
        }
        at += 1;
        continue;
      }

      // The other side's line: anchored at the position it occupied, which is where the cursor
      // sits when a user selects "the deleted line".
      if (covers(at) || covers(at - 1)) {
        lines.add(`${hunk.index}:${line.index}`);
        touched = true;
      }
    }

    if (touched) hunks.add(hunk.index);
  }

  // Pairs: a line on the other side is anchored by position, which in a run means every
  // one of them sits at the same number — choosing `B` of `b c` → `B C` also chose `-c`, `C`'s
  // partner. Within a run, a paired other-side line follows its partner instead, and an unpaired
  // one is taken only with the whole run, or where the run has nothing on the ranges' side (a
  // pure deletion, chosen by its position).
  for (const hunk of file.hunks) {
    let at = 0;
    while (at < hunk.lines.length) {
      if (hunk.lines[at]!.kind === 'context' || hunk.lines[at]!.kind === 'no-newline') {
        at += 1;
        continue;
      }
      const run: PatchLine[] = [];
      while (at < hunk.lines.length && hunk.lines[at]!.kind !== 'context') {
        if (hunk.lines[at]!.kind !== 'no-newline') run.push(hunk.lines[at]!);
        at += 1;
      }
      const key = (line: PatchLine) => `${hunk.index}:${line.index}`;
      const mine = run.filter((line) => line.kind === own);
      const other = run.filter((line) => line.kind !== own);
      if (mine.length === 0) continue;
      const whole = mine.every((line) => lines.has(key(line)));
      for (const [i, line] of other.entries()) {
        const partner = mine[i];
        if (partner ? lines.has(key(partner)) : whole) lines.add(key(line));
        else lines.delete(key(line));
      }
    }
  }
  for (const index of [...hunks]) {
    if (![...lines].some((each) => each.startsWith(`${index}:`))) hunks.delete(index);
  }

  return { hunks, lines };
}

/**
 * Every line of each **change** the ranges touch: a run of consecutive added and removed lines,
 * which is what the editor's change markers and inline widget call one change.
 * A git hunk merges changes that sit within its context of each other, so rolling back the
 * whole hunk took a neighbouring change with it.
 */
export function changesFromRanges(
  file: FilePatch,
  ranges: ReadonlyArray<{ start: number; end: number }>,
  side: 'new' | 'old' = 'new',
): Selection {
  const touched = selectionFromRanges(file, ranges, side);
  const lines = new Set<string>();
  for (const hunk of file.hunks) {
    if (!touched.hunks.has(hunk.index)) continue;
    let run: string[] = [];
    let hit = false;
    const close = () => {
      if (hit) for (const key of run) lines.add(key);
      run = [];
      hit = false;
    };
    for (const line of hunk.lines) {
      if (line.kind === 'context') {
        close();
        continue;
      }
      if (line.kind === 'no-newline') continue;
      const key = `${hunk.index}:${line.index}`;
      run.push(key);
      if (touched.lines?.has(key)) hit = true;
    }
    close();
  }
  return { hunks: touched.hunks, lines };
}

/** Every line of whichever hunks the selection touches — "stage this hunk". */
export function hunksFromRanges(
  file: FilePatch,
  ranges: ReadonlyArray<{ start: number; end: number }>,
  side: 'new' | 'old' = 'new',
): Selection {
  return { hunks: selectionFromRanges(file, ranges, side).hunks };
}

/**
 * The patch for whichever hunks a cursor or selection touches (REQ-DIF-043).
 *
 * Built from the *same* machinery partial staging uses — `parsePatch`, `hunksFromRanges`,
 * `buildFilePatch` — rather than a second implementation beside it. REQ-DIF-043 is the same
 * operation aimed at a different diff, and this project has twice recorded what happens when
 * one act grows two implementations.
 *
 * `null` for a selection that touches no change: the cursor is in a context line, or in a file
 * the diff does not mention. That is a refusal, not an empty patch — `git apply` accepts an
 * empty patch and reports success, which would tell the user their hunk was applied.
 */
export function hunkPatchFor(
  diff: string,
  path: string,
  ranges: ReadonlyArray<{ start: number; end: number }>,
  side: 'new' | 'old' = 'new',
): string | null {
  const files = parsePatch(diff);
  // Matched on the *new* path, which is the side the editor's line numbers belong to. A file
  // renamed between the two revisions still diffs under its new name here.
  const file = files.find((candidate) => candidate.newPath === path)
    ?? files.find((candidate) => candidate.oldPath === path)
    ?? (files.length === 1 ? files[0] : undefined);
  if (!file) return null;

  const selection = hunksFromRanges(file, ranges, side);
  if (selection.hunks.size === 0) return null;
  return buildFilePatch(file, selection);
}

/**
 * What a selection covers, in the file's own line numbers, so the question before a
 * rollback can name it: the new side's lines of the added lines it takes back (as ranges), and the
 * removed lines it restores, with the new-side line they sat after. Not git hunks,
 * which are not what is rolled back.
 */
export function selectedSpans(file: FilePatch, selection: Selection): { lines: [number, number][]; restored: number; after: number } {
  const lines: [number, number][] = [];
  let restored = 0;
  let after = -1;
  for (const hunk of file.hunks) {
    if (!selection.hunks.has(hunk.index)) continue;
    let next = hunk.newStart;
    for (const line of hunk.lines) {
      const taken = selection.lines === undefined || selection.lines.has(`${hunk.index}:${line.index}`);
      if (line.kind === 'context') next += 1;
      else if (line.kind === 'added') {
        if (taken) {
          const last = lines[lines.length - 1];
          if (last && last[1] === next - 1) last[1] = next;
          else lines.push([next, next]);
        }
        next += 1;
      } else if (line.kind === 'removed' && taken) {
        restored += 1;
        if (after < 0) after = next - 1;
      }
    }
  }
  return { lines, restored, after: Math.max(after, 0) };
}
