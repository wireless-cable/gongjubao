/**
 * Incremental NUL-delimited output parsing (REQ-GIT-021, REQ-ARC-023).
 *
 * Records arrive as they are produced rather than after the process exits, so a log of
 * 100 000 commits never exists as one string in memory. The splitter holds only the
 * trailing partial record between chunks.
 */
export class NulSplitter {
  private remainder = '';

  /** Complete records contained in this chunk. The partial tail is carried over. */
  push(chunk: string): string[] {
    const combined = this.remainder + chunk;
    const parts = combined.split('\0');
    this.remainder = parts.pop() ?? '';
    return parts;
  }

  /**
   * The final record, if the stream did not end with a delimiter.
   *
   * Git terminates each record with NUL, so a non-empty remainder at end of stream means
   * truncated output — worth returning rather than silently dropping.
   */
  end(): string[] {
    const tail = this.remainder;
    this.remainder = '';
    return tail === '' ? [] : [tail];
  }

  get pending(): number {
    return this.remainder.length;
  }
}

/**
 * The paths of a `-z` listing (`ls-files -z`, `diff --name-only -z`, `diff-tree -z`), as git
 * wrote them. Without `-z` git C-quotes a name holding `"`, `\` or a control character
 * and a newline split cannot carry a newline in a name; trimming each line also cut a leading
 * or trailing space off a real name (measured, git 2.56).
 */
export function nulPaths(stdout: string): string[] {
  return stdout.split('\0').filter((path) => path !== '');
}

/**
 * The line git finished on (REQ-GIT-025).
 *
 * What a failed command is reported with, and what a progress chunk is reduced to: git
 * writes its counters and its advice to stderr as well as its refusal, and the refusal
 * is last. Thirteen call sites spelled this out, four of them having to remember their
 * own `?? ''` for the empty case.
 */
export function lastLine(output: string): string {
  return output.trim().split('\n').at(-1) ?? '';
}

/**
 * Why a command failed, in git's own words (REQ-GIT-025): its first `fatal:` or `error:` line, else its last line.
 *
 * `lastLine` alone answers `''` for a refusal that printed nothing to stderr, which reads
 * in a notification as though nothing had gone wrong. The branch, tag and create listings
 * and the unmerged probe share this one exit-code fallback, so a rejected argument list
 * and an empty result are never the same value.
 *
 * `failureNotification` keeps a copy of the rule deliberately: its `detail` is the *whole*
 * stderr, because a notification's detail pane has room for it and one line of a hook's
 * output is not the failure.
 */
export function failureReason(result: { stderr: string; exitCode: number }): string {
  // git's first `fatal:` or `error:` line is the cause; what follows wraps it or retries, and the last line can be
  // "Aborting" or a submodule's "Failed to clone 'lib/proto' a second time, aborting" (measured on
  // git 2.56). Without one, a hook's last word.
  // Without its `fatal: ` or `error: `, which "Could not …:" already says; a line ending in `:` takes the indented
  // lines under it (the files a checkout would overwrite), five at most.
  const lines = result.stderr.split(/\r?\n/);
  const at = lines.findIndex((line) => /^(?:fatal|error): /.test(line));
  if (at < 0) return lastLine(result.stderr) || `git exited ${result.exitCode}`;
  const reason = (lines[at] as string).trimEnd().replace(/^(?:fatal|error): /, '');
  if (!reason.endsWith(':')) return reason;
  const end = lines.findIndex((line, index) => index > at && !/^\s+\S/.test(line));
  const listed = lines.slice(at + 1, end < 0 ? lines.length : end).map((line) => line.trim());
  return listed.length === 0 ? reason : `${reason} ${[...listed.slice(0, 5), ...(listed.length > 5 ? ['…'] : [])].join(', ')}`;
}

/**
 * DESIGN.md: the reason after "Could not …: " — `failureReason` without a closing period, so the
 * message's own period ends the sentence once (git's `fatal: …` lines mostly have none, some do).
 */
export function gitReason(result: { stderr: string; exitCode: number }): string {
  return failureReason(result).replace(/[\s.]+$/, '');
}

/**
 * A run that failed and is said: not one cancelled on its review page (exit 130 with `cancelled`,
 * `GitExecutor.declined`), which ran nothing and is not an error. A genuine exit 130 is.
 */
export function failed(result: { exitCode: number; cancelled: boolean }): boolean {
  return result.exitCode !== 0 && !result.cancelled;
}

/**
 * ASCII record and unit separators, written as escapes.
 *
 * **Never as literal bytes.** A raw control character makes git class the file as binary,
 * and `grep` then skips it silently in every scan over `src/` — which is how a NUL in
 * `core/commit/guards.ts` hid from every search in this project. `check:encoding` catches
 * it now; this is where the value lives, so there is one place to get it wrong rather
 * than six.
 *
 * Six modules each declared their own unit separator under five different names, three of
 * them repeating that warning verbatim. The published names stay — `TAG_FIELD`,
 * `REFLOG_FIELD`, `FIELD_SEPARATOR`, `FIELD` — because each belongs to its own format's
 * vocabulary and tier 1 imports them by those names. They are aliases of one constant now
 * rather than six independent chances to type a byte instead of an escape.
 */
export const RECORD_SEPARATOR = '\u001e';
export const UNIT_SEPARATOR = '\u001f';

/**
 * A `log -z` stream of records, as groups (file history and the commit index each
 * walked it with the same loop).
 *
 * Each record opens with `RECORD_SEPARATOR`, its header values split by `UNIT_SEPARATOR`; the
 * NUL-separated fields git prints after it (statuses, paths) belong to it. The newline before a
 * record's first field is the format's line ending, not part of a name, and is dropped; a field
 * before the first record has no record to belong to and is dropped too.
 */
export function groupRecords(stdout: string): { head: string[]; fields: string[] }[] {
  const groups: { head: string[]; fields: string[] }[] = [];
  for (const raw of stdout.split('\0')) {
    const field = raw.startsWith('\n') ? raw.slice(1) : raw;
    if (field === '') continue;
    if (field.startsWith(RECORD_SEPARATOR)) {
      groups.push({ head: field.slice(RECORD_SEPARATOR.length).split(UNIT_SEPARATOR), fields: [] });
      continue;
    }
    groups.at(-1)?.fields.push(field);
  }
  return groups;
}

/**
 * git's stderr for a progress notification: every finished line, in order. A line ends at `\n` or
 * at `\r` (git redraws a percentage in place); an unfinished one waits for the next chunk.
 *
 * Chunks are the pipe's, not git's lines: on a busy extension host one chunk held a pre-receive
 * hook's lines and the push's verdict (measured: a host blocked for 300 ms got the whole rejected
 * push in one to three chunks), so reporting each chunk's last line dropped the hook's line, and a
 * split mid-line showed half of one. VS Code throttles `progress.report` to one message per 100 ms
 * (ExtHostProgress, 1.143), so a line each costs no more round trips than a chunk each.
 */
export function progressLines(report: (line: string) => void): (chunk: string) => void {
  let rest = '';
  return (chunk) => {
    const parts = (rest + chunk).split(/\r|\n/);
    rest = parts.pop() ?? '';
    for (const part of parts) if (part.trim()) report(part.trim());
  };
}

/** A path for a message or the log: control characters and bidi controls escaped, so a name stays on its line. */
export function printable(path: string): string {
  return path.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, (char) =>
    ({ '\n': '\\n', '\r': '\\r', '\t': '\\t' })[char] ?? `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
