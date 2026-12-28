import { isFullOid } from './object-id';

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
    // Without a NUL the text is only appended, which copies nothing: splitting it with every chunk would copy a
    // message of many MB again for each one.
    if (!chunk.includes('\0')) {
      this.remainder += chunk;
      return [];
    }
    const parts = (this.remainder + chunk).split('\0');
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
 * A reason without the spaces and periods at its end, for a sentence that ends itself. The lookbehind lets a match start
 * only at the first character of a run, so a long run inside the text (a server can write one) is read one time.
 */
export const withoutPeriod = (reason: string): string => reason.replace(/(?<![\s.])[\s.]+$/, '');

/** A message without the line breaks at its end, read one time as `withoutPeriod` does. */
export const withoutEndLines = (text: string): string => text.replace(/(?<!\n)\n+$/, '');

/**
 * DESIGN.md: the reason after "Could not …: " — `failureReason` without a closing period, so the
 * message's own period ends the sentence once (git's `fatal: …` lines mostly have none, some do).
 */
export function gitReason(result: { stderr: string; exitCode: number }): string {
  return withoutPeriod(failureReason(result));
}

/**
 * A run that failed and is said: not one cancelled on its review page (exit 130 with `cancelled`,
 * `GitExecutor.declined`), which ran nothing and is not an error. A genuine exit 130 is.
 */
export function failed(result: { exitCode: number; cancelled: boolean }): boolean {
  return result.exitCode !== 0 && !result.cancelled;
}

/**
 * Rows of `count` values, from output split at NUL whose format has NUL after each value and none anywhere else
 * (`-z` ends a row; `for-each-ref` has no `-z`, so its format ends with `%00`, and its own newline then starts the
 * next row). A row that does not fit, or that was cut short, is left out.
 */
export function valueRows(values: readonly string[], count: number, fits: (row: readonly string[]) => boolean): string[][] {
  const rows: string[][] = [];
  for (let at = 0; at + count <= values.length; at += count) {
    const row = values.slice(at, at + count);
    row[0] = row[0]!.replace(/^\n/, '');
    if (fits(row)) rows.push(row);
  }
  return rows;
}

/**
 * The ASCII unit separator, only for values that cannot hold it: ref names (`check-ref-format` refuses control
 * characters) and git's own values. Text that somebody writes, such as a name or a message, has NUL between its
 * values: `valueRows` and `RecordSplitter`.
 *
 * **Never as a literal byte.** A raw control character makes git class the file as binary, and
 * `grep` then skips it silently in every scan over `src/`; `check:encoding` refuses it.
 */
export const UNIT_SEPARATOR = '\u001f';

/** One commit of a `git log -z`: the format's values, and what `--name-only` or `--name-status` printed after them. */
export interface GitRecord {
  readonly head: string[];
  readonly names: string[];
}

/**
 * The commits of a `git log -z` stream whose format is `%x00%H` and then `%x00<value>` for each further
 * value (`count` values with the hash).
 *
 * NUL is the one byte that no value can hold: git reads a commit as a C string, so a NUL in a name or a
 * message ends it, also one that the commit's `encoding` header decodes to (UTF-7 `+AAA-`), and a path
 * cannot have one. So values are told apart by their position alone, whatever is in them:
 *
 *     stream := commit*      commit := "" value{count} name*
 *
 * A value can be empty and a name never is, so the first empty field after the values starts the next
 * commit. The newline before the first name is git's own line ending. The same bytes come from git
 * 2.25.0, 2.26.0, 2.29.0, 2.38.5, 2.44.4, 2.45.0 and 2.56.1 (measured).
 *
 * **Not for a combined diff.** `git show` of a merge with conflicts prints one more NUL before its names, which
 * reads as the next commit. `git log` with names prints none for a merge, whatever `log.diffMerges` says (measured
 * on 2.25.0, 2.29.0, 2.44.4 and 2.56.1), so names are read from `git log` only.
 *
 * A commit with text in front of it, or whose first value is no object id, is not guessed at: it is given with an
 * empty `head`, so that a page still counts it, and counted in `refused`. git prints a signature check in front of
 * a commit when `log.showSignature` is on, so `BASE_CONFIG` turns the setting off.
 */
export class RecordSplitter {
  /** How many commits did not fit. */
  refused = 0;
  private readonly fields = new NulSplitter();
  private head: string[] | undefined;
  /** What stands in front of the commit's first NUL: nothing, or it is refused. */
  private lead = '';
  private names: string[] = [];
  /** The characters in `head` and `names`, one more for each NUL. */
  private held = 0;
  private readonly count: number;
  private readonly named: boolean;

  /** `named`: names follow the values, so a commit is whole only when the next one starts. */
  constructor(count: number, named: boolean) {
    this.count = count;
    this.named = named;
  }

  /** How many characters of a commit wait for its end. */
  get unfinished(): number {
    return this.held + this.fields.pending;
  }

  /** The commits that are whole with this chunk. */
  push(chunk: string): GitRecord[] {
    return this.take(this.fields.push(chunk));
  }

  /** The last commit, once git has exited. */
  end(): GitRecord[] {
    const out = this.take(this.fields.end());
    if (this.head?.length === this.count) this.close(out);
    this.head = undefined;
    return out;
  }

  /** Whole runs at a time rather than field by field: this reads every commit of a history. */
  private take(fields: readonly string[]): GitRecord[] {
    const out: GitRecord[] = [];
    for (let at = 0; at < fields.length;) {
      if (this.head === undefined) {
        this.lead = fields[at]!;
        this.head = [];
        at += 1;
      } else if (this.head.length < this.count) {
        const values = fields.slice(at, at + this.count - this.head.length);
        this.head = this.head.length === 0 ? values : [...this.head, ...values];
        at += values.length;
        for (const value of values) this.held += value.length + 1;
        if (!this.named && this.head.length === this.count) this.close(out);
      } else if (fields[at] === '') {
        this.close(out);
      } else {
        const name = fields[at]!;
        this.held += name.length + 1;
        this.names.push(this.names.length === 0 && name.startsWith('\n') ? name.slice(1) : name);
        at += 1;
      }
    }
    return out;
  }

  private close(out: GitRecord[]): void {
    if (this.lead === '' && isFullOid(this.head?.[0] ?? '')) out.push({ head: this.head as string[], names: this.names });
    else {
      this.refused += 1;
      out.push({ head: [], names: [] });
    }
    this.head = undefined;
    this.names = [];
    this.held = 0;
  }
}

/** The commits that could be read. */
export const readable = (records: readonly GitRecord[]): GitRecord[] => records.filter((record) => record.head.length > 0);

/** Every readable commit of a finished `RecordSplitter` stream. */
export function readRecords(stdout: string, count: number, named: boolean): GitRecord[] {
  const splitter = new RecordSplitter(count, named);
  return readable([...splitter.push(stdout), ...splitter.end()]);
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

/** Whether a line of a list, such as `.gitignore`, can hold `path`: a line break in it would start another entry. */
export const fitsOnLine = (path: string): boolean => !/[\r\n]/.test(path);

/** A path for a message or the log: control characters and bidi controls escaped, so a name stays on its line. */
export function printable(path: string): string {
  return path.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, (char) =>
    ({ '\n': '\\n', '\r': '\\r', '\t': '\\t' })[char] ?? `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
