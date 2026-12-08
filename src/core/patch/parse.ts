/**
 * Parsing a unified diff into hunks and lines (REQ-CMT-030, REQ-CMT-031).
 *
 * The commit view needs to offer a checkbox per hunk, and per line within a hunk, so the
 * diff has to be a structure rather than text.
 */

import { emptyBlob } from '../git/object-id';

export type LineKind = 'context' | 'added' | 'removed' | 'no-newline';

export interface PatchLine {
  kind: LineKind;
  /** Without the leading +, - or space. */
  text: string;
  /** Index within the hunk, for stable selection ids. */
  index: number;
}

export interface Hunk {
  /** Index within the file, for stable selection ids. */
  index: number;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  /** Text after the `@@ … @@`, which git fills with the enclosing function. */
  heading: string;
  lines: PatchLine[];
}

export interface FilePatch {
  /** The `a/` side path. */
  oldPath: string;
  /** The `b/` side path. */
  newPath: string;
  /** `diff --git` and the lines up to the first `@@`. */
  header: string[];
  hunks: Hunk[];
  /** A binary file has no hunks and cannot be partially staged. */
  binary: boolean;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/**
 * Parse `git diff` output into one entry per file.
 *
 * Written against real output rather than the format's prose: a hunk header may omit the
 * count when it is 1, `\ No newline at end of file` is a line of its own that belongs to
 * whichever side preceded it, and a binary file has a marker instead of hunks.
 */
export function parsePatch(diff: string): FilePatch[] {
  const files: FilePatch[] = [];
  const lines = diff.split('\n');

  let current: FilePatch | null = null;
  let hunk: Hunk | null = null;

  const closeHunk = (): void => {
    if (current && hunk) current.hunks.push(hunk);
    hunk = null;
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      closeHunk();
      const match = line.match(/^diff --git a\/(.*) b\/(.*)$/);
      current = {
        oldPath: match?.[1] ?? '',
        newPath: match?.[2] ?? '',
        header: [line],
        hunks: [],
        binary: false,
      };
      files.push(current);
      continue;
    }
    if (!current) continue;

    const header = line.match(HUNK);
    if (header) {
      closeHunk();
      hunk = {
        index: current.hunks.length,
        oldStart: Number(header[1]),
        oldCount: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newCount: header[4] === undefined ? 1 : Number(header[4]),
        heading: header[5] ?? '',
        lines: [],
      };
      continue;
    }

    if (!hunk) {
      if (/^Binary files .* differ$/.test(line) || line.startsWith('GIT binary patch')) current.binary = true;
      // Everything before the first hunk is the file header: index, mode, ---/+++.
      if (line !== '') current.header.push(line);
      continue;
    }

    // An empty *context* line in a unified diff is a single space, never an empty
    // string: git prefixes every line. A bare '' is the trailing artifact of splitting
    // the output on newline, and treating it as context inflates the hunk's counts and
    // emits a phantom line that git then refuses to apply.
    const kind: LineKind | null =
      line.startsWith('+') ? 'added'
      : line.startsWith('-') ? 'removed'
      : line.startsWith(' ') ? 'context'
      : line.startsWith('\\') ? 'no-newline'
      : null;

    if (kind === null) {
      // Anything else ends the hunk — the next file's header, or trailing output.
      closeHunk();
      continue;
    }

    hunk.lines.push({
      kind,
      text: kind === 'no-newline' ? line : line.slice(1),
      index: hunk.lines.length,
    });
  }

  closeHunk();
  return files;
}

export function countLines(lines: readonly PatchLine[]): { old: number; new: number } {
  let oldCount = 0;
  let newCount = 0;
  for (const line of lines) {
    if (line.kind === 'context') {
      oldCount += 1;
      newCount += 1;
    } else if (line.kind === 'removed') oldCount += 1;
    else if (line.kind === 'added') newCount += 1;
  }
  return { old: oldCount, new: newCount };
}

/**
 * A side's blob id from the file's `index <old>..<new>` header line (full with
 * `--full-index`), or null. For `git diff` the old side is the index entry; for `git diff --cached`
 * the new side is.
 */
export function indexBlobOf(file: FilePatch, side: 'old' | 'new'): string | null {
  for (const line of file.header) {
    const match = /^index ([0-9a-f]+)\.\.([0-9a-f]+)(?: |$)/.exec(line);
    if (match) return (side === 'old' ? match[1] : match[2]) ?? null;
  }
  return null;
}

/** The stage-0 blob id in `git ls-files -s` output (`<mode> <id> <stage>\t<path>`), or null. */
export function stagedBlobOf(lsFiles: string): string | null {
  const match = /^\d{6} ([0-9a-f]+) 0\t/m.exec(lsFiles);
  return match?.[1] ?? null;
}

/**
 * Whether the index entry `now` is still the side `built` a diff was read
 * from. An intent-to-add entry (`git add -N`) diffs from all zeros while `ls-files` shows the
 * empty blob of the repository's hash format (sha1 or sha256, measured), and is the same entry.
 */
export function sameIndexEntry(built: string | null, now: string | null): boolean {
  if (!built || !now) return false;
  if (built === now) return true;
  return /^0+$/.test(built) && (['sha1', 'sha256'] as const).some((f) => emptyBlob(f) === now && now.length === built.length);
}

