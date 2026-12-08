/**
 * A bounded worker pool for refreshing many repositories (REQ-GIT-036).
 *
 * Twenty-five repositories refreshed serially is twenty-five round trips end to end;
 * refreshed all at once it is twenty-five concurrent `git` processes. Neither is what a
 * status refresh should cost, so the work runs concurrently with a ceiling.
 */

interface PoolResult<T> {
  fulfilled: T[];
  /** Failures are returned, not thrown: one bad repository must not fail the refresh. */
  rejected: Array<{ index: number; error: unknown }>;
}

export const DEFAULT_CONCURRENCY = 8;

export async function mapWithConcurrency<I, O>(
  items: readonly I[],
  worker: (item: I, index: number) => Promise<O>,
  limit: number = DEFAULT_CONCURRENCY,
): Promise<PoolResult<O>> {
  const bounded = Math.max(1, Math.min(limit, items.length || 1));
  const fulfilled: O[] = new Array(items.length);
  const rejected: Array<{ index: number; error: unknown }> = [];

  let next = 0;
  const run = async (): Promise<void> => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      try {
        fulfilled[index] = await worker(items[index] as I, index);
      } catch (error) {
        rejected.push({ index, error });
      }
    }
  };

  await Promise.all(Array.from({ length: bounded }, run));
  return { fulfilled: fulfilled.filter((value) => value !== undefined) as O[], rejected };
}

/**
 * How many repositories a fetch or pull over all of them runs at once (REQ-SYN-013):
 * `gongjubao.parallelSyncJobs`, 4 by default, 1 to 16. Clamped rather than refused, as the
 * automatic fetch's interval is: a setting that silently does nothing is worse than a near one.
 */
export const DEFAULT_SYNC_JOBS = 4;
export const MAX_SYNC_JOBS = 16;

export function syncJobs(configured: unknown): number {
  return typeof configured === 'number' && Number.isFinite(configured) ? Math.min(MAX_SYNC_JOBS, Math.max(1, Math.floor(configured))) : DEFAULT_SYNC_JOBS;
}

/**
 * Every repository through `work`, at most `limit` at once, results in the items' order
 * (REQ-SYN-013). Once `signal` aborts, an item not yet started gets `stopped(item)` instead,
 * and an `undefined` from it leaves that item out. The running ones see the same signal,
 * which is how Cancel stops them. Unlike a refresh, a throw is not swallowed: every item
 * settles first (one repository's failure does not stop the others), then the first is rethrown.
 *
 * Items for which `store` returns the same key run one after another inside one job:
 * linked worktrees of one repository are separate repositories here but share one object store and
 * one `refs/remotes/*`, and the git queue (REQ-GIT-024) is keyed by working tree, so two fetches or
 * pulls in them at once fail with `cannot lock ref`. Callers pass the repository's `commonDir`.
 */
export async function eachBounded<I, O>(
  items: readonly I[],
  limit: number,
  signal: AbortSignal,
  work: (item: I) => Promise<O>,
  stopped: (item: I) => O | undefined,
  store?: (item: I) => unknown,
): Promise<O[]> {
  const groups = new Map<unknown, number[]>();
  items.forEach((item, index) => {
    const key = store ? store(item) : index;
    const group = groups.get(key);
    if (group) group.push(index); else groups.set(key, [index]);
  });
  const results: Array<O | undefined> = new Array(items.length);
  const failures: Array<{ index: number; error: unknown }> = [];
  await mapWithConcurrency([...groups.values()], async (indexes) => {
    for (const index of indexes) {
      const item = items[index] as I;
      try {
        results[index] = signal.aborted ? stopped(item) : await work(item);
      } catch (error) {
        failures.push({ index, error });
      }
    }
  }, limit);
  if (failures.length > 0) throw failures.sort((a, b) => a.index - b.index)[0]?.error;
  return results.filter((value) => value !== undefined) as O[];
}
