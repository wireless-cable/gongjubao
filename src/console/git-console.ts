import * as vscode from 'vscode';
import { localise } from '../l10n';
import { ConsoleBuffer, formatEntry } from '../core/console/entry';
import { LiveConsole, type ConsoleLine } from '../core/console/live';
import type { GitExecutor, RunEvent } from '../git/executor';

/**
 * The Git console (REQ-TW-010, REQ-TW-011, REQ-TW-012, REQ-NTF-020).
 *
 * An output channel rather than a webview or a tree: it is read-only by construction,
 * so REQ-TW-012 — "a transcript, not a terminal" — holds structurally rather than by
 * discipline. The buffer behind it is what makes the transcript copyable, since an
 * output channel's contents cannot be read back.
 */
export class GitConsole implements vscode.Disposable {
  private readonly channel: vscode.OutputChannel;
  private readonly buffer = new ConsoleBuffer();
  private readonly subscriptions: vscode.Disposable[] = [];
  /** What is written while mutations run (`LiveConsole`). */
  private readonly transcript = new LiveConsole((lines, now) => this.write(lines, now));
  /** Lines waiting for the next write: one `append` per `WRITE_MS`, however chatty git is. */
  private pending: string[] = [];
  private timer: NodeJS.Timeout | undefined;

  constructor(
    executor: GitExecutor,
    /** Maps a working directory to the repository's badge label. */
    private readonly labelFor: (cwd: string) => string,
  ) {
    this.channel = vscode.window.createOutputChannel('GongJuBao Git Console');
    this.subscriptions.push(this.channel);

    // Subscribing here rather than logging at each call site: an unlogged command is one
    // the user cannot debug, and call sites forget.
    this.follow(executor);
  }

  /**
   * Records every run of `executor`; `program` names it on the line when it is not git (Scalar). The
   * disposable ends both subscriptions.
   */
  follow(executor: GitExecutor, program?: string): vscode.Disposable {
    // This executor's runs still open, so a dispose can end them (`LiveConsole.drop`).
    const open = new Set<number>();
    const watching = executor.watch((event) => {
      if (event.kind === 'started') open.add(event.run);
      else if (event.kind === 'failed') open.delete(event.run);
      this.onEvent(event, program);
    });
    const observing = executor.observe((record) => {
      // Every entry is in the buffer at once, for Copy and reveal; only the writing may wait (`LiveConsole`).
      const stored = this.buffer.add({
        timestamp: Date.now(),
        repository: this.labelFor(record.cwd),
        args: record.args,
        ...(program ? { program } : {}),
        exitCode: record.exitCode,
        durationMs: record.durationMs,
        stderr: record.stderr,
        cancelled: record.cancelled,
        ...(record.probe ? { probe: true } : {}),
        ...(record.dryRun ? { dryRun: true } : {}),
        ...(record.heldOpen ? { heldOpen: true } : {}),
      });
      if (record.run !== undefined) open.delete(record.run);
      if (record.run !== undefined && this.transcript.has(record.run)) this.transcript.ended(record.run, stored);
      else this.transcript.other(record.cwd, stored);
    });
    const both = { dispose: () => { watching.dispose(); observing.dispose(); this.transcript.drop(open); open.clear(); } };
    this.subscriptions.push(both);
    return both;
  }

  /** A mutation queued, started, writing, or ended before it could run. */
  private onEvent(event: RunEvent, program: string | undefined): void {
    if (event.kind === 'output') {
      this.transcript.output(event.run, event.stream, event.text);
      return;
    }
    if (event.kind === 'failed') {
      this.transcript.failed(event.run, event.error);
      return;
    }
    const head = { timestamp: Date.now(), repository: this.labelFor(event.cwd), args: event.args, ...(program ? { program } : {}) };
    if (event.kind === 'queued') this.transcript.queued(head, event.ahead);
    else if (event.kind === 'declined') this.transcript.declined(head);
    else this.transcript.started(event.run, event.cwd, head, event.waitedMs);
  }

  /**
   * Throttled: output lines wait up to `WRITE_MS` and go in one `append`; a start or an
   * end (`now`) writes what waits first, so the order stays the order things happened.
   */
  private write(lines: readonly ConsoleLine[], now = false): void {
    for (const line of lines) this.pending.push(typeof line === 'string' ? line : localise(line));
    if (now) {
      this.drain();
      return;
    }
    // A redraw (`\r`) makes no line yet; the timer writes its latest value.
    this.timer ??= setTimeout(() => this.drain(), GitConsole.WRITE_MS);
  }

  private drain(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    // Redrawn progress that changed since it was last written, at most once per `PROGRESS_MS`; until
    // then the timer stays armed for it.
    if (Date.now() - this.progressAt >= GitConsole.PROGRESS_MS) {
      this.progressAt = Date.now();
      for (const line of this.transcript.flush()) this.pending.push(typeof line === 'string' ? line : localise(line));
    } else if (this.transcript.redrawing) {
      this.timer = setTimeout(() => this.drain(), GitConsole.WRITE_MS);
    }
    if (this.pending.length === 0) return;
    this.channel.appendLine(this.pending.join('\n'));
    this.pending = [];
  }

  /** How often a running command's lines are written, and its redrawn progress at most. */
  static readonly WRITE_MS = 250;
  /** A `--progress` counter's latest value is written at most this often. */
  static readonly PROGRESS_MS = 1000;
  private progressAt = 0;

  /** The id of the most recent entry, for a notification to point at (REQ-TW-011). */
  get lastEntryId(): number | undefined {
    return this.buffer.all.at(-1)?.id;
  }

  /**
   * Reveal the console (REQ-TW-011).
   *
   * An output channel reveals its end, which is where a just-failed command sits — the
   * case the action exists for. It cannot scroll to an arbitrary earlier entry, so the
   * entry is re-appended as a marked excerpt when an older one is requested.
   */
  reveal(entryId?: number): void {
    const entry = entryId === undefined ? undefined : this.buffer.find(entryId);
    if (entry && entry.id !== this.buffer.all.at(-1)?.id) {
      this.channel.appendLine(`--- details for entry ${entry.id} ---`);
      this.channel.appendLine(localise(formatEntry(entry)));
    }
    this.channel.show(true);
  }

  /**
   * Reveal the last failed run of `args` (the Create Worktree page's Show Git Console): by the time somebody
   * clicks, later commands are at the end, so the entry is found and re-appended as `reveal` does. Its args end
   * with `args`: the executor puts its own `-c` settings first.
   */
  revealFailed(args: readonly string[]): void {
    const entry = [...this.buffer.all].reverse().find((each) => each.exitCode !== 0 && each.args.slice(-args.length).join('\0') === args.join('\0'));
    this.reveal(entry?.id);
  }

  clear(): void {
    this.buffer.clear();
    this.channel.clear();
  }

  /** REQ-NTF-020: copyable for bug reports. */
  async copyToClipboard(): Promise<number> {
    // Localised per row, then joined: the newline is layout, not language.
    await vscode.env.clipboard.writeText(this.buffer.toText().map(localise).join('\n'));
    return this.buffer.size;
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
  }
}
