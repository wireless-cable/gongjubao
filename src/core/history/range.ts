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

import { isFullOid } from '../git/object-id';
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

/**
 * A header line: U+001E, then the values with NUL between them, which no value can hold.
 *
 * `-L` prints diffs, so NUL cannot tell the revisions apart: a changed line can hold any byte. But git puts
 * `+`, `-`, a space, `@`, `\` or a word of its own in front of each line it prints of a diff, and no value of the
 * header can hold a newline, so only the format starts a line with U+001E.
 */
const RANGE_FORMAT = '%x1e%H%x00%an%x00%aI%x00%s';
const RANGE_VALUES = 4;
/** `\n` itself, not `^` with the `m` flag, which also matches after a carriage return in a changed line. */
const RANGE_START = /(?:^|\n)\u001e/;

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
 * Measured layout: the header line, a blank line, then a unified diff, then the next header. A header
 * with another number of values or without an object id is left out.
 */
export function parseRangeLog(stdout: string): RangeRevision[] {
  const revisions: RangeRevision[] = [];
  for (const chunk of stdout.split(RANGE_START)) {
    const lineBreak = chunk.indexOf('\n');
    const values = (lineBreak < 0 ? chunk : chunk.slice(0, lineBreak)).split('\0');
    const [hash = '', author = '', date = '', subject = ''] = values;
    if (values.length !== RANGE_VALUES || !isFullOid(hash)) continue;
    const diff = lineBreak < 0 ? '' : chunk.slice(lineBreak + 1).replace(/^\n+/, '');
    // `diff --git a/<path> b/<path>` names the path as it was at this revision, which is
    // how a rename shows up without asking for it. The first line only: a changed line can hold this text.
    const named = /^diff --git a\/(.+?) b\//.exec(diff);
    revisions.push({
      hash,
      author,
      date,
      subject: subject.trimEnd(),
      diff: diff.trimEnd(),
      path: named?.[1] ?? '',
    });
  }
  return revisions;
}

/**
 * `rangeArgs`' output as it arrives. Only the revision that is still arriving is parsed again with each chunk: all
 * of it each time costs the square of the output.
 */
export class RangeStream {
  /** The revisions that are whole: another one started after them. */
  readonly whole: RangeRevision[] = [];
  private rest = '';

  /** The revisions so far, the last of which can still be arriving. */
  push(chunk: string): RangeRevision[] {
    this.rest += chunk;
    const last = this.rest.lastIndexOf('\n\u001e');
    if (last > 0) {
      this.whole.push(...parseRangeLog(this.rest.slice(0, last)));
      this.rest = this.rest.slice(last);
    }
    return [...this.whole, ...parseRangeLog(this.rest)];
  }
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
