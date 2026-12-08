import { formatDuration, formatEntry, formatLive, formatTagged, heldOpenNote, MIN_RETENTION, outcomeOf, type ConsoleEntry } from './entry';
import { subcommandOf } from '../review/describe';
import { message, type Message } from '../l10n/message';

/**
 * A running command's output, as lines for the Git console while it runs.
 *
 * An output channel only appends, so a `--progress` counter that git redraws with `\r` would be a
 * line per redraw: hundreds for one push. A line that ends in `\n` is written as it completes; one
 * that git redraws (`\r`) keeps only its latest value, which is written when the line completes, or
 * by `flush` (the adapter's timer), only when it changed since the last write. A command that hangs
 * at "Writing objects: 45%" still shows that, once.
 */
export class LiveLines {
  private partial = '';
  private redrawn = '';
  private written = '';

  /** The lines that complete with `chunk`, in order. */
  push(chunk: string): string[] {
    const lines: string[] = [];
    let text = this.partial + chunk;
    for (;;) {
      const at = text.search(/[\r\n]/);
      if (at < 0) break;
      const line = text.slice(0, at);
      const end = text[at];
      // `\r\n` ends a line, as `\n` does.
      const skip = end === '\r' && text[at + 1] === '\n' ? 2 : 1;
      text = text.slice(at + skip);
      if (end === '\r' && skip === 1) {
        if (line !== '') this.redrawn = line;
        continue;
      }
      const done = line === '' ? this.redrawn : line;
      this.redrawn = '';
      if (done !== '' && done !== this.written) lines.push(done);
      this.written = done === '' ? this.written : '';
    }
    this.partial = text;
    return lines;
  }

  /** Whether a redrawn value waits to be written. */
  get redrawing(): boolean {
    return this.redrawn !== '' && this.redrawn !== this.written;
  }

  /** The redrawn line's latest value, when it changed since it was last written; else nothing. */
  flush(): string[] {
    if (this.redrawn === '' || this.redrawn === this.written) return [];
    this.written = this.redrawn;
    return [this.redrawn];
  }

  /** Whatever is left when the command ends: the last redrawn value, and an unterminated line. */
  end(): string[] {
    const lines = this.flush();
    if (this.partial !== '') lines.push(this.partial);
    this.partial = '';
    this.redrawn = '';
    return lines;
  }
}

/** A console line: ours to localise (`Message`), or git's own, as it came (`string`). */
export type ConsoleLine = Message | string;

type Head = Pick<ConsoleEntry, 'timestamp' | 'repository' | 'args' | 'program'>;

interface Running {
  out: LiveLines;
  err: LiveLines;
  /** `git push`: the program and the subcommand. */
  command: string;
  repository: string;
  cwd: string;
}

const commandOf = (head: Head): string => `${head.program ?? 'git'} ${subcommandOf(head.args) ?? ''}`;

/**
 * What the Git console writes while mutations run, and in which order.
 *
 * A mutation's first line is its full command (`formatLive`); every later line — its start after a
 * wait, git's output, its end — is named by its subcommand (`[git push]`), and by its repository too
 * while two run at once. A repository's successful reads that end while one of its mutations runs
 * are held and written after that mutation's end, so the refresh they belong to does not bury the
 * command a person is watching; failed ones are written at once. `emit`'s `now` says the lines are
 * a start or an end, which the adapter writes at once; output it may batch.
 */
export class LiveConsole {
  private readonly live = new Map<number, Running>();
  private readonly held = new Map<string, ConsoleLine[]>();

  constructor(
    private readonly emit: (lines: readonly ConsoleLine[], now: boolean) => void,
    /** At most this many reads are held per repository; reaching it writes them (the console's own retention). */
    private readonly heldMax = MIN_RETENTION,
  ) {}

  has(run: number): boolean {
    return this.live.has(run);
  }

  queued(head: Head, ahead: string): void {
    this.emit([formatLive(head, { waitingFor: ahead })], true);
  }

  declined(head: Head): void {
    this.emit([formatTagged(commandOf(head), message('cancelled while waiting'))], true);
  }

  started(run: number, cwd: string, head: Head, waitedMs?: number): void {
    const running: Running = { out: new LiveLines(), err: new LiveLines(), command: commandOf(head), repository: head.repository, cwd };
    this.live.set(run, running);
    if (!this.held.has(cwd)) this.held.set(cwd, []);
    this.emit([waitedMs === undefined
      ? formatLive(head, {})
      : formatTagged(this.tag(running), message('running… (waited {0})', formatDuration(waitedMs)))], true);
  }

  output(run: number, stream: 'out' | 'err', text: string): void {
    const running = this.live.get(run);
    if (!running) return;
    const lines = running[stream].push(text);
    // A redraw (`\r`) makes no line yet; `flush` writes its latest value.
    this.emit(lines.map((line) => this.line(running, line)), false);
  }

  ended(run: number, entry: ConsoleEntry): void {
    this.close(run, (tag) => [formatTagged(tag, outcomeOf(entry)), ...(entry.heldOpen ? [message('  [{0}] {1}', tag, heldOpenNote())] : [])]);
  }

  failed(run: number, error: string): void {
    this.close(run, (tag) => [formatTagged(tag, message('could not start: {0}', error))]);
  }

  /** Any other command's end: a read, as a rule. */
  other(cwd: string, entry: ConsoleEntry): void {
    const line = formatEntry(entry);
    const held = this.held.get(cwd);
    if (!held || entry.exitCode !== 0 || entry.cancelled) {
      this.emit([line], true);
      return;
    }
    held.push(line);
    if (held.length >= this.heldMax) this.emit(held.splice(0), true);
  }

  /** The runs of an executor no longer followed (its `follow` disposed): ended here, and what they held written. */
  drop(runs: Iterable<number>): void {
    for (const run of runs) this.close(run, (tag) => [formatTagged(tag, message('no longer followed'))]);
  }

  /** Each redrawn progress value that changed since it was last written. */
  flush(): ConsoleLine[] {
    return [...this.live.values()].flatMap((running) => [...running.err.flush(), ...running.out.flush()].map((line) => this.line(running, line)));
  }

  get redrawing(): boolean {
    return [...this.live.values()].some((running) => running.err.redrawing || running.out.redrawing);
  }

  private close(run: number, end: (tag: string) => ConsoleLine[]): void {
    const running = this.live.get(run);
    if (!running) return;
    const lines: ConsoleLine[] = [...running.out.end(), ...running.err.end()].map((line) => this.line(running, line));
    lines.push(...end(this.tag(running)));
    this.live.delete(run);
    if (![...this.live.values()].some((other) => other.cwd === running.cwd)) {
      lines.push(...(this.held.get(running.cwd) ?? []));
      this.held.delete(running.cwd);
    }
    this.emit(lines, true);
  }

  private tag(running: Running): string {
    return this.live.size > 1 ? `${running.repository}: ${running.command}` : running.command;
  }

  private line(running: Running, line: string): string {
    return `  [${this.tag(running)}] ${line}`;
  }
}
