/**
 * Coalescing filesystem-event storms (REQ-GIT-012).
 *
 * An interactive rebase over 200 commits touches HEAD, the index and `rebase-merge/`
 * hundreds of times in a few seconds. Refreshing per event is 200 refresh cycles; the
 * acceptance criterion allows at most 5.
 *
 * A plain trailing debounce would coalesce the whole rebase into one refresh at the very
 * end, which is correct but leaves the UI stale for its whole duration. `maxWait` is
 * what bounds staleness: the first refresh fires promptly and further ones at most once
 * per window, however long the storm runs.
 */

interface DebounceOptions {
  /** Quiet period before firing. */
  wait: number;
  /** Longest a pending call may be deferred, however many events keep arriving. */
  maxWait: number;
}

export interface Debounced {
  /** Record an event. */
  trigger(now?: number): void;
  /** Fire immediately if anything is pending. */
  flush(now?: number): void;
  cancel(): void;
  readonly pending: boolean;
}

type Timer = {
  set(callback: () => void, delay: number): unknown;
  clear(handle: unknown): void;
};

const realTimer: Timer = {
  set: (callback, delay) => setTimeout(callback, delay),
  clear: (handle) => clearTimeout(handle as Parameters<typeof clearTimeout>[0]),
};

export function debounce(run: () => void, options: DebounceOptions, timer: Timer = realTimer): Debounced {
  let handle: unknown;
  let firstTriggerAt: number | null = null;

  const fire = (): void => {
    if (handle !== undefined) timer.clear(handle);
    handle = undefined;
    firstTriggerAt = null;
    run();
  };

  return {
    trigger(now = Date.now()): void {
      if (firstTriggerAt === null) firstTriggerAt = now;

      // However long the storm lasts, do not defer past maxWait from its start.
      const remainingBudget = options.maxWait - (now - firstTriggerAt);
      const delay = Math.max(0, Math.min(options.wait, remainingBudget));

      if (handle !== undefined) timer.clear(handle);
      handle = timer.set(fire, delay);
    },
    flush(): void {
      if (handle !== undefined) fire();
    },
    cancel(): void {
      if (handle !== undefined) timer.clear(handle);
      handle = undefined;
      firstTriggerAt = null;
    },
    get pending(): boolean {
      return handle !== undefined;
    },
  };
}

/** Defaults: prompt enough to feel live, slow enough to coalesce a rebase. */
export const REFRESH_DEBOUNCE: DebounceOptions = { wait: 250, maxWait: 1500 };
