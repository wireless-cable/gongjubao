/**
 * History for a selected range (REQ-HIS-010, REQ-HIS-011, REQ-HIS-012).
 *
 * `git log -L <start>,<end>:<path>`, which the requirement names explicitly.
 *
 * **What `-L` actually tracks, measured rather than assumed.** It follows a *range of
 * lines* backwards through one file's history — including across git renames, which it
 * does on its own without `--follow`. What it does **not** do is follow *content*. A range
 * whose text was moved in from another file traces back to whatever previously occupied
 * those line numbers, which may be unrelated text.
 *
 * That was measured. A file whose lines 4–6 were replaced with content copied from
 * `source.txt` gave a trail ending at the file's own creation commit, complete with
 * `new file mode` — where those line numbers had held the words `four` and `five`, nothing
 * to do with the content the user selected. The naive completeness check ("did the trail
 * end at a file creation?") therefore answers *yes* on exactly the case REQ-HIS-011 exists
 * to catch, which is why the marker below is unconditional.
 */

import { RECORD_SEPARATOR as RECORD, UNIT_SEPARATOR as FIELD } from '../git/delimited';
import { message, type Message } from '../l10n/message';

/** One revision in a range's history. */
export interface RangeRevision {
  readonly hash: string;
  readonly subject: string;
  readonly author: string;
  readonly date: string;
  /** The unified diff of the range at this revision. */
  readonly diff: string;
  /** The path as it was named at this revision — `-L` follows renames on its own. */
  readonly path: string;
}

export const RANGE_FORMAT = '%x1e%H%x1f%an%x1f%aI%x1f%s';

/**
 * Build the command.
 *
 * `-L` takes its argument as `<start>,<end>:<path>`, so the path is part of the *option
 * value* rather than a separate argument. `--end-of-options` therefore protects the
 * revision but not the path — and it does not need to: a path inside an option value is
 * never re-read as a flag. The line numbers are ordered and floored at 1, because git
 * rejects a reversed or zero range and an editor selection can produce both.
 */
export function rangeArgs(path: string, start: number, end: number, revision = 'HEAD'): string[] {
  const from = Math.max(1, Math.min(start, end));
  const to = Math.max(1, Math.max(start, end));
  return ['log', `-L${from},${to}:${path}`, `--format=${RANGE_FORMAT}`, '--end-of-options', revision];
}

/**
 * Parse the stream.
 *
 * Measured layout: the format field, a blank line, then a unified diff, then the next
 * record. Records are separated by the leading `\x1e`, and the diff is everything between
 * one record's header and the next.
 */
export function parseRangeLog(stdout: string): RangeRevision[] {
  const revisions: RangeRevision[] = [];
  for (const chunk of stdout.split(RECORD)) {
    if (chunk.trim() === '') continue;
    const lineBreak = chunk.indexOf('\n');
    const header = lineBreak < 0 ? chunk : chunk.slice(0, lineBreak);
    const parts = header.split(FIELD);
    const diff = lineBreak < 0 ? '' : chunk.slice(lineBreak + 1).replace(/^\n+/, '');
    // `diff --git a/<path> b/<path>` names the path as it was at this revision, which is
    // how a rename shows up without asking for it.
    const named = /^diff --git a\/(.+?) b\//m.exec(diff);
    revisions.push({
      hash: (parts[0] ?? '').trim(),
      author: parts[1] ?? '',
      date: parts[2] ?? '',
      // Subject last, rejoined: it is the field whose content is the user's.
      subject: parts.slice(3).join(FIELD).trimEnd(),
      diff: diff.trimEnd(),
      path: named?.[1] ?? '',
    });
  }
  return revisions;
}

/**
 * REQ-HIS-011: the trail's end is always marked, never implied.
 *
 * The marker is unconditional because there is no honest way to tell a complete history
 * from a truncated one out of `-L` output alone — see the note at the top of this file.
 * Claiming completeness we cannot establish is the failure the requirement names.
 */
export const TRAIL_END_MARKER =
  'The trail ends here. `git log -L` follows a range through one file’s history and '
  + 'does not follow content moved in from another file, so earlier history may exist '
  + 'elsewhere.';

/**
 * Whether a revision replaced the range wholesale.
 *
 * A diff that removes every line and adds different ones, retaining no context, is what a
 * content move looks like from inside `-L`. It is a **hint**, not a finding — the same
 * shape occurs when someone rewrites a function in place — so it is surfaced as "this may
 * be where the content came from", never as a conclusion.
 */
export function looksLikeContentMove(diff: string): boolean {
  const body = diff.split('\n').filter((line) => /^[-+ ]/.test(line) && !/^(\+\+\+|---)/.test(line));
  if (body.length === 0) return false;
  const context = body.filter((line) => line.startsWith(' '));
  const removed = body.filter((line) => line.startsWith('-'));
  const added = body.filter((line) => line.startsWith('+'));
  return context.length === 0 && removed.length > 0 && added.length > 0;
}

/**
 * REQ-HIS-012: warn before running on a file with many revisions.
 *
 * The count is passed as a *number* rather than as `toLocaleString('en')` text. Grouping
 * digits is formatting, and formatting belongs where the reader's language is known — the
 * renderer groups it with `Intl.NumberFormat`, so a French reader gets `5 000` instead of
 * an English `5,000` meaning five.
 */
export function rangeCostWarning(revisions: number, threshold: number): Message | null {
  if (revisions <= threshold) return null;
  return message('This file has {0} {0,choice,1#revision|2#revisions}. Tracing a range through {0,choice,1#it|2#all of them} can take a'
    + ' while; it runs in the background and can be cancelled.', revisions);
}
