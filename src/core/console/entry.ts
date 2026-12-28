/**
 * The Git console's transcript (REQ-TW-010, REQ-NTF-020).
 *
 * The buffer, not the view, is the source of truth. A VS Code output channel cannot be
 * read back programmatically, so "copyable to the clipboard for bug reports" needs the
 * entries kept here.
 */

import { message, type Message } from '../l10n/message';
import { copiedArgument, displayArgument } from '../review/quote';

export interface ConsoleEntry {
  id: number;
  /** Epoch milliseconds. */
  timestamp: number;
  /** The repository's badge label, or `—` for a workspace-wide command. */
  repository: string;
  /** The full argument vector, credentials already redacted (REQ-GIT-023). */
  args: readonly string[];
  /** The program, when it is not git: `scalar` (REQ-GIT-060). */
  program?: string;
  exitCode: number | null;
  durationMs: number;
  stderr: string;
  cancelled: boolean;
  /**
   * The command asked a question whose "no" is a non-zero exit (REQ-TW-010).
   *
   * The entry is kept and printed exactly as it ran — a transcript that hides commands is one
   * nobody can debug with — and the outcome says which kind of failure it was. Reported from
   * the field: *"In the GongJuBao Git Console I get fatal errors … but this one exists"*,
   * against `git show :0:<path>`, which VS Code's quick diff asks for on every file opened in
   * a repository and which fails, correctly, for every file that is not in the index.
   */
  probe?: boolean;
  /** Run in a review-mode dry run's sandbox, not the repository (design §4.3). */
  dryRun?: boolean;
  /** Git had exited, and a process it started still held its output; the run ended without it. */
  heldOpen?: boolean;
}

/** REQ-NTF-020 requires at least 1 000. */
export const MIN_RETENTION = 1000;

export class ConsoleBuffer {
  private readonly entries: ConsoleEntry[] = [];
  private nextId = 1;

  constructor(private readonly capacity: number = MIN_RETENTION) {
    if (capacity < MIN_RETENTION) {
      throw new Error(`Console retention must be at least ${MIN_RETENTION} entries (REQ-NTF-020)`);
    }
  }

  add(entry: Omit<ConsoleEntry, 'id'>): ConsoleEntry {
    const stored: ConsoleEntry = { ...entry, id: this.nextId++ };
    this.entries.push(stored);
    // Oldest out first: a long session must not grow without bound.
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity);
    return stored;
  }

  get all(): readonly ConsoleEntry[] {
    return this.entries;
  }

  get size(): number {
    return this.entries.length;
  }

  find(id: number): ConsoleEntry | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  clear(): void {
    this.entries.length = 0;
  }

  /** The whole transcript, for the clipboard (REQ-NTF-020). */
  /**
   * Every entry, for the clipboard.
   *
   * A list of messages rather than one joined string: the join is a newline between rows of
   * a transcript, which the adapter does after localising each — this layer cannot localise
   * and must not decide the text.
   */
  toText(): readonly Message[] {
    return this.entries.map((entry) => formatEntry(entry, true));
  }
}

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

/** `HH:MM:SS.mmm` — a transcript is read by eye, so the date is not repeated per line. */
export function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** The command line itself is data, not prose: each argument quoted by `quoted` for the shells of this system. */
function headOf(entry: Pick<ConsoleEntry, 'timestamp' | 'repository' | 'args' | 'program'>, quoted: (arg: string) => string = displayArgument): string {
  return `[${formatTimestamp(entry.timestamp)}] ${entry.repository}$ ${entry.program ?? 'git'} ${entry.args.map((arg) => quoted(arg)).join(' ')}`;
}

/**
 * The first line a mutation gets, when it is queued behind another command of its
 * repository or when it starts, so a command that hangs is in the console while it hangs. Its later
 * lines name it by its subcommand only (`formatTagged`, `LiveConsole`).
 */
export function formatLive(
  entry: Pick<ConsoleEntry, 'timestamp' | 'repository' | 'args' | 'program'>,
  state: { waitingFor?: string },
): Message {
  const outcome = state.waitingFor !== undefined ? message('waiting for {0}', state.waitingFor) : message('running…');
  return message('{0}\n  → {1}', headOf(entry), outcome);
}

/** A later line of a running command's entry, named by `tag` (`git push`). */
export function formatTagged(tag: string, outcome: Message): Message {
  return message('  [{0}] → {1}', tag, outcome);
}

/** How a run ended: cancelled, exited, or still running. */
export function outcomeOf(entry: ConsoleEntry): Message {
  // What a reader is *told* about the run — cancelled, running, exited — is prose and is a message.
  return entry.cancelled
    ? message('cancelled after {0}', formatDuration(entry.durationMs))
    : entry.exitCode === null
      ? message('running…')
      : entry.probe && entry.exitCode !== 0
        // Not an error, and the transcript says so rather than leaving a reader to work it out
        // from a `fatal:` line git wrote about a question it was asked.
        ? message('exit {0} in {1} — asked and answered no', entry.exitCode, formatDuration(entry.durationMs))
        : message('exit {0} in {1}', entry.exitCode, formatDuration(entry.durationMs));
}

/** Said after git's own lines, so the last one is still git's. */
export const heldOpenNote = (): Message => message('git exited; a process it started still holds its output');

/**
 * One entry as it appears in the console.
 *
 * Every argument is there, quoted. For the clipboard (`copied`) one that has no form that is safe in each shell of the
 * system is `NOT_COPIED`.
 */
export function formatEntry(entry: ConsoleEntry, copied = false): Message {
  const head = headOf(entry, copied ? copiedArgument : displayArgument);
  const outcome = outcomeOf(entry);
  // Git's own stderr, indented and passed through untouched (REQ-A11Y-022).
  const stderr = entry.stderr.trimEnd();
  const body = stderr === '' ? '' : `\n${stderr.split('\n').map((line) => `  ${line}`).join('\n')}`;
  if (entry.heldOpen) {
    const held = heldOpenNote();
    return entry.dryRun ? message('dry run: {0}\n  → {1}{2}\n  {3}', head, outcome, body, held) : message('{0}\n  → {1}{2}\n  {3}', head, outcome, body, held);
  }
  return entry.dryRun ? message('dry run: {0}\n  → {1}{2}', head, outcome, body) : message('{0}\n  → {1}{2}', head, outcome, body);
}
