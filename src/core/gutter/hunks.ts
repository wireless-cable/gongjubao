/**
 * Locating and navigating change hunks in the active editor
 * (REQ-EDT-003, REQ-EDT-004, REQ-EDT-005).
 *
 * The gutter markers themselves are the platform's, drawn from the `QuickDiffProvider`
 * of REQ-EDT-001. What is ours is knowing which hunk a line belongs to, which hunk comes
 * next, and which hunks a selection touches.
 */

import type { FilePatch, Hunk } from '../patch/parse';

/** A hunk's extent on the new side, as 1-based inclusive editor lines. */
interface HunkRange {
  hunk: Hunk;
  start: number;
  end: number;
  /** A pure deletion occupies no line; it sits between `start - 1` and `start`. */
  deletion: boolean;
}

/**
 * Where each hunk sits in the editor.
 *
 * A hunk that only removes lines has nothing to highlight — its new-side count is zero —
 * so it is anchored at the line that now follows it and marked as a deletion. Treating it
 * as an ordinary range would highlight an unrelated line.
 */
export function hunkRanges(file: FilePatch): HunkRange[] {
  return file.hunks.map((hunk) => {
    const added = hunk.lines.filter((line) => line.kind === 'added').length;
    const context = hunk.lines.filter((line) => line.kind === 'context').length;
    const newCount = added + context;

    if (added === 0) {
      return { hunk, start: hunk.newStart, end: hunk.newStart, deletion: true };
    }
    return { hunk, start: hunk.newStart, end: hunk.newStart + newCount - 1, deletion: false };
  });
}

/** The hunk containing a line, or null. */
export function hunkAt(file: FilePatch, line: number): Hunk | null {
  for (const range of hunkRanges(file)) {
    if (line >= range.start && line <= range.end) return range.hunk;
  }
  return null;
}

/**
 * The next changed hunk after `line`, wrapping to the first (REQ-EDT-003).
 *
 * Wrapping matters: a user stepping through changes should not silently stop at the last
 * one and appear to have stopped working.
 */
export function nextHunk(file: FilePatch, line: number): HunkRange | null {
  const ranges = hunkRanges(file);
  if (ranges.length === 0) return null;
  return ranges.find((range) => range.start > line) ?? ranges[0] ?? null;
}

export function previousHunk(file: FilePatch, line: number): HunkRange | null {
  const ranges = hunkRanges(file);
  if (ranges.length === 0) return null;
  const before = ranges.filter((range) => range.end < line);
  return before.at(-1) ?? ranges.at(-1) ?? null;
}

/** The text a hunk replaced, for Copy Previous Content. */
export function previousContent(hunk: Hunk): string {
  return hunk.lines
    .filter((line) => line.kind === 'context' || line.kind === 'removed')
    .map((line) => line.text)
    .join('\n');
}
