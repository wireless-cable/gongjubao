/**
 * Per-repository serialisation of mutating git commands (REQ-GIT-024).
 *
 * Two commands that both take `index.lock` cannot run at once: the loser fails with
 * "Unable to create index.lock: File exists", which surfaces to the user as a spurious
 * error for something they did nothing wrong to trigger. Staging then committing in
 * quick succession is the ordinary way to hit it.
 *
 * Reads are deliberately not queued. `GIT_OPTIONAL_LOCKS=0` keeps them off the index
 * lock, so making them wait behind a slow mutation would stall the UI for no benefit.
 */
import { optionWords, subcommandAt } from '../review/describe';

/**
 * REQ-DIF-119: what a queued job can change, which decides what it locks.
 * - `tree`: the working tree (and with it, perhaps, the index and HEAD): a checkout, a merge, a stash, a hard reset.
 * - `index`: the index or HEAD, never a file in the working tree, and no hook runs: an add, a mixed reset.
 *   A commit is `tree`: its hooks (pre-commit, lint-staged) may stash, rewrite and restore files.
 * - `refs`: neither: a fetch, a push, a tag, a kept (backup) ref under `refs/gongjubao/`, an object written
 *   (`hash-object -w`). It locks nothing.
 * A command not in a list is `tree`, so a new one locks too much rather than too little.
 */
export type Affects = 'refs' | 'index' | 'tree';

/** A repository's lock: the most a running or queued job can change, or null when none can change anything. */
export type Lock = Exclude<Affects, 'refs'> | null;

const REFS_ONLY = new Set(['fetch', 'push', 'remote', 'tag', 'notes', 'hash-object']);
const INDEX_ONLY = new Set(['add', 'update-index', 'write-tree', 'commit-tree']);

/**
 * What `git <args>` can change (`Affects`), read from its subcommand and options. Global options before
 * the subcommand (the gated commit's `-c core.hooksPath=…`) are skipped, as `subcommandOf` skips them.
 */
export function affects(args: readonly string[]): Affects {
  const at = subcommandAt(args);
  const command = at < 0 ? '' : args[at] as string;
  const rest = args.slice(at + 1);
  const has = (...flags: string[]) => optionWords(rest).some((arg) => flags.includes(arg));
  if (REFS_ONLY.has(command)) return 'refs';
  // A kept ref (`keptRef`): the backup an Undo or a removal leaves. Any other ref, HEAD among them, counts.
  if (command === 'update-ref') return rest.some((arg) => arg.startsWith('refs/gongjubao/')) && !rest.includes('HEAD') ? 'refs' : 'index';
  if (INDEX_ONLY.has(command)) return 'index';
  if (command === 'rm' || command === 'apply') return has('--cached') ? 'index' : 'tree';
  if (command === 'restore') return has('--staged', '-S') && !has('--worktree', '-W') ? 'index' : 'tree';
  if (command === 'reset') return has('--hard', '--keep', '--merge') ? 'tree' : 'index';
  if (command === 'read-tree') return has('-u') ? 'tree' : 'index';
  return 'tree';
}

const RANK = { refs: 0, index: 1, tree: 2 } as const;

export class RepositoryQueue {
  private readonly tails = new Map<string, Promise<unknown>>();
  private readonly depths = new Map<string, number>();
  /** What is queued per repository, for Dump Diagnostics. */
  private readonly entries = new Map<string, Array<{ label: string; queuedAt: number; startedAt?: number; done?: boolean }>>();
  /** Told when a repository's lock rises, and when it has stayed lower for `idleAfterMs`. */
  private readonly listeners = new Set<(key: string, lock: Lock) => void>();
  /** Per repository, how many queued or running jobs change the index (`index`) or the working tree (`tree`). */
  private readonly counts = new Map<string, { index: number; tree: number }>();
  /** The timer that will report a repository's lower lock, while one waits out `idleAfterMs`. */
  private readonly lowering = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * `idleAfterMs`: a job queued within this long after the queue emptied keeps the repository
   * busy, so a caller's chain of awaited commands (a `--continue` and its reads in between) is one busy
   * period, and a view's controls do not flicker between them.
   */
  constructor(private readonly idleAfterMs = 50) {}

  /**
   * REQ-DIF-119: `listener(key, lock)` when a job is queued that raises the repository's lock (`Lock`),
   * and with the lower lock once it has stayed lower for `idleAfterMs`. Only what this queue holds counts, which is
   * every mutating command and planned job, and of those only what can change the index or the working tree
   * (`affects`): a read is never queued, and a fetch or a kept ref locks nothing.
   */
  onBusy(listener: (key: string, lock: Lock) => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  /**
   * The repository's lock now. It is not the last event's: over the `idleAfterMs` grace this is already
   * lower while the event still says the higher lock. On purpose: a view asks this when its own write ends, and its
   * own commands just ended then, so the event's lock would be its own.
   */
  busyAt(key: string): Lock {
    const count = this.counts.get(key);
    return !count ? null : count.tree > 0 ? 'tree' : count.index > 0 ? 'index' : null;
  }

  private tell(key: string, lock: Lock): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(key, lock);
      } catch {
        // A listener's failure is its own; the queue and the other listeners go on.
      }
    }
  }

  /** A job that changes `what` was queued (`+1`) or settled (`-1`) for `key`. */
  private count(key: string, what: Affects, by: 1 | -1): void {
    if (what === 'refs') return;
    const before = this.busyAt(key);
    const count = this.counts.get(key) ?? { index: 0, tree: 0 };
    count[what] += by;
    if (count.index === 0 && count.tree === 0) this.counts.delete(key);
    else this.counts.set(key, count);
    const now = this.busyAt(key);
    if (now === before) return;
    clearTimeout(this.lowering.get(key));
    this.lowering.delete(key);
    // Told at once when it rises, also inside the grace: a listener that read `busyAt` lower meanwhile (a view whose
    // own write just ended) learns of the next job; the same lock again changes nothing for the others.
    if (RANK[now ?? 'refs'] > RANK[before ?? 'refs']) {
      this.tell(key, now);
      return;
    }
    this.lowering.set(key, setTimeout(() => {
      this.lowering.delete(key);
      this.tell(key, this.busyAt(key));
    }, this.idleAfterMs));
  }

  /**
   * Run `work` after everything already queued for `key` has settled. `what`: what it can change,
   * `affects(args)` for a command; a planned job's command is known only inside it, so it counts as `tree`.
   * `signal`: a job cancelled before it starts stops locking at once, not when the job
   * ahead ends; its slot stays in the chain, and `work` sees the abort when its turn comes.
   */
  run<T>(key: string, work: () => Promise<T>, label = '', what: Affects = 'tree', signal?: AbortSignal): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    this.depths.set(key, (this.depths.get(key) ?? 0) + 1);
    this.count(key, what, 1);
    let counted = true;
    const uncount = () => {
      if (!counted) return;
      counted = false;
      this.count(key, what, -1);
    };
    const cancelled = () => { if (entry.startedAt === undefined) uncount(); };
    const entry: { label: string; queuedAt: number; startedAt?: number; done?: boolean } = { label, queuedAt: Date.now() };
    this.entries.set(key, [...(this.entries.get(key) ?? []), entry]);
    // `done` before the caller hears the result, so a job that has finished is never
    // reported as the one ahead (the entry itself goes a few turns later).
    const started = () => {
      entry.startedAt = Date.now();
      signal?.removeEventListener('abort', cancelled);
      return work().finally(() => { entry.done = true; });
    };
    if (signal?.aborted) cancelled();
    else signal?.addEventListener('abort', cancelled, { once: true });

    // `catch` before chaining: one failed command must not cancel the queue behind it.
    const result = previous.then(started, started);
    void result.then(() => undefined, () => undefined).then(() => {
      const left = (this.entries.get(key) ?? []).filter((each) => each !== entry);
      if (left.length === 0) this.entries.delete(key);
      else this.entries.set(key, left);
    });

    const settled = result.then(
      () => undefined,
      () => undefined,
    ).then(() => {
      const depth = (this.depths.get(key) ?? 1) - 1;
      if (depth <= 0) {
        this.depths.delete(key);
        this.tails.delete(key);
      } else {
        this.depths.set(key, depth);
      }
      uncount();
    });

    this.tails.set(key, settled);
    return result;
  }

  /** How many operations are queued or running for a repository. */
  depth(key: string): number {
    return this.depths.get(key) ?? 0;
  }

  get busy(): boolean {
    return this.depths.size > 0;
  }

  /** Each repository's queue: what runs, what waits, and for how long. */
  snapshot(now: number): Record<string, Array<{ label: string; waitingMs: number; runningMs: number | null }>> {
    return Object.fromEntries([...this.entries].map(([key, list]) => [key, list.filter((entry) => entry.done !== true).map((entry) => ({
      label: entry.label,
      waitingMs: (entry.startedAt ?? now) - entry.queuedAt,
      runningMs: entry.startedAt === undefined ? null : now - entry.startedAt,
    }))]));
  }
}
