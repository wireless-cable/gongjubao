import type * as vscode from 'vscode';
import type { GitExecutor } from '../git/executor';
import { GraphSplitter, nextSource, type GraphRecord } from '../core/log/order';

/**
 * One `git log` for the Log, read a page at a time (REQ-PERF-002's scrolling on `large`, and
 * REQ-LOG-009's one order, which is what lets a page fall back to `--skip` unchanged).
 *
 * A process per page with `--skip` pays the whole `--date-order` start-up over every ref
 * each time — 1.3 s a page on `large`, about five and a half
 * minutes to scroll to the end — while one process streams all 250 000 commits in ~2 s. So the
 * first page starts one process that stays: it reads one page ahead and then parks, its stdout
 * paused on a promise (the executor's backpressure), git blocked on a full pipe, until the
 * next page is taken. Memory while parked is one pipe plus the page read ahead.
 *
 * `--decorate=full` is computed when the process starts, so its decorations are only as fresh
 * as the refs at that moment: the Log kills the stream on every ref change and starts again
 * from the first page, which is what keeps them right.
 *
 * A parked `git log` holds the pack files it has mapped open, so a `git gc` meanwhile leaves the
 * old pack on disk until the stream ends; no lock is held and nothing else waits on it. The idle
 * timeout bounds how long that lasts.
 */
export class LogStream implements vscode.Disposable {
  /** Records handed out so far — the `--skip` a fallback would resume from. */
  delivered = 0;
  private readonly records: GraphRecord[] = [];
  private readonly splitter = new GraphSplitter();
  private readonly abort = new AbortController();
  private ended = false;
  private healthy = true;
  /** How many records to read ahead before parking; set by the first `take`. */
  private ahead = Number.POSITIVE_INFINITY;
  private wake: (() => void) | undefined;
  private notify: (() => void) | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private readonly createdAt = Date.now();

  /** Dump Diagnostics: whether git is parked, a reader is waiting, and since when. */
  report(): unknown {
    return {
      key: this.key.slice(0, 200),
      ageMs: Date.now() - this.createdAt,
      delivered: this.delivered,
      buffered: this.records.length,
      ended: this.ended,
      healthy: this.healthy,
      disposed: this.disposed,
      gitParked: this.wake !== undefined,
      readerWaiting: this.notify !== undefined,
    };
  }

  constructor(
    git: GitExecutor,
    cwd: string,
    args: readonly string[],
    /** The walk this stream answers; the Log takes from it only for an identical one. */
    readonly key: string,
    private readonly idleMs = 60_000,
  ) {
    void git.run([...args], {
      cwd,
      signal: this.abort.signal,
      parkable: true,
      stdoutChunk: 64 * 1024,
      onStdout: (chunk) => this.receive(chunk),
    }).then(
      (result) => {
        if (result.exitCode === 0 && !result.cancelled) this.records.push(...this.splitter.end());
        else this.healthy = false;
      },
      () => { this.healthy = false; },
    ).finally(() => {
      this.ended = true;
      this.notify?.();
    });
  }

  /**
   * The next `limit` records. `complete` is false when the process ended early — killed or
   * failed — so the caller tops the page up from `--skip` rather than reading a short page as
   * the end of history; a clean end of history is `complete` with fewer records.
   */
  async take(limit: number): Promise<{ records: GraphRecord[]; complete: boolean }> {
    this.restartIdle();
    this.ahead = limit;
    while (this.records.length < limit && !this.ended) {
      await new Promise<void>((resolve) => { this.notify = resolve; this.release(); });
      this.notify = undefined;
    }
    const records = this.records.splice(0, limit);
    this.delivered += records.length;
    this.release();
    return { records, complete: records.length === limit || this.healthy };
  }

  /** Whether this stream can serve the page that starts at `skip` for this walk. */
  serves(key: string, skip: number): boolean {
    return !this.disposed && this.key === key && this.delivered === skip && (this.healthy || this.records.length > 0);
  }

  private disposed = false;

  dispose(): void {
    this.disposed = true;
    if (this.idle) clearTimeout(this.idle);
    this.abort.abort();
    this.release();
  }

  /** Parked while a page is read ahead; woken when it is taken, or when the stream ends. */
  private receive(chunk: string): Promise<void> | undefined {
    this.records.push(...this.splitter.push(chunk));
    this.notify?.();
    if (this.disposed || this.records.length < this.ahead) return undefined;
    return new Promise<void>((resolve) => { this.wake = resolve; });
  }

  private release(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }

  private restartIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.dispose(), this.idleMs);
    this.idle.unref?.();
  }
}

/**
 * How many repositories a multi-root Log streams. Each parked stream is one `git log`
 * process; the rest are paged with `--skip`, exact within one repository, at the ~1.1 s walk
 * setup per page that `large` measures. A stress workspace of 61 roots holds 8 processes.
 */
export const MAX_STREAMED_ROOTS = 8;

interface Source {
  readonly root: string;
  stream: LogStream | undefined;
  /** Records read from this repository so far — its own `--skip`. */
  fetched: number;
  /** Read but not yet shown: the merge has taken another repository's newer commits first. */
  buffer: GraphRecord[];
  done: boolean;
}

/**
 * A multi-root Log, a page at a time — one parked `LogStream` per repository (up to
 * `MAX_STREAMED_ROOTS`, the rest paged) merged head by head with `nextSource`, the same merge
 * `mergePages` makes on the paged route, so a page reads the same from either. A stream that
 * dies is topped up from `--skip` and that repository is paged from then on.
 */
export class MultiStream implements vscode.Disposable {
  /** Rows handed out so far — the `skip` the next continuing page starts at. */
  emitted = 0;
  private readonly sources: Source[];
  private disposed = false;

  /** Dump Diagnostics: each repository's stream, or that it is paged. */
  report(): unknown {
    return {
      emitted: this.emitted,
      disposed: this.disposed,
      sources: this.sources.map((source) => ({ root: source.root, fetched: source.fetched, stream: source.stream?.report() ?? 'paged' })),
    };
  }

  constructor(
    git: GitExecutor,
    roots: readonly { readonly root: string; readonly args: readonly string[] }[],
    /** The walk this answers; the Log takes from it only for an identical one. */
    readonly key: string,
    idleMs: number,
    /** One repository's records from `skip`, by `--skip` (the paged route for one root). */
    private readonly paged: (root: string, skip: number, limit: number) => Promise<GraphRecord[]>,
  ) {
    this.sources = roots.map(({ root, args }, index) => ({
      root,
      stream: index < MAX_STREAMED_ROOTS ? new LogStream(git, root, args, `${key}\0${root}`, idleMs) : undefined,
      fetched: 0,
      buffer: [],
      done: false,
    }));
  }

  serves(key: string, skip: number): boolean {
    return !this.disposed && this.key === key && this.emitted === skip;
  }

  /** The next `limit` rows of the merge, each with the repository it came from. */
  async take(limit: number, dateOf: (record: GraphRecord) => string): Promise<{ record: GraphRecord; root: string }[]> {
    const rows: { record: GraphRecord; root: string }[] = [];
    while (rows.length < limit) {
      await Promise.all(this.sources.filter((source) => source.buffer.length === 0 && !source.done)
        .map((source) => this.refill(source, limit)));
      const next = nextSource(this.sources.map((source) =>
        (source.buffer.length > 0 ? Date.parse(dateOf(source.buffer[0]!)) : undefined)));
      if (next < 0) break;
      const source = this.sources[next]!;
      rows.push({ record: source.buffer.shift()!, root: source.root });
    }
    this.emitted += rows.length;
    return rows;
  }

  private async refill(source: Source, limit: number): Promise<void> {
    let records: GraphRecord[];
    if (source.stream) {
      const taken = await source.stream.take(limit);
      records = taken.records;
      if (!taken.complete) {
        source.stream.dispose();
        source.stream = undefined;
        records = [...records, ...await this.paged(source.root, source.fetched + records.length, limit - records.length)];
      }
    } else {
      records = await this.paged(source.root, source.fetched, limit);
    }
    source.fetched += records.length;
    source.buffer.push(...records);
    if (records.length < limit) source.done = true;
  }

  dispose(): void {
    this.disposed = true;
    for (const source of this.sources) source.stream?.dispose();
  }
}
