/**
 * DESIGN §8.1: a native tree view cannot be dimmed or overlaid, so its whole waiting
 * indicator is its own progress bar, on the same clock as the webviews (REQ-LOG-130: a load that
 * ends within it MUST NOT animate).
 */

/**
 * REQ-LOG-130's 300 ms, the clock every wait shares.
 * ponytail: `SPINNER_AFTER_MS` (`./waiting`) is the same 300 ms; this one constant can
 * replace both.
 */
export const TREE_PROGRESS_AFTER_MS = 300;

/**
 * `work`, unchanged. Once it has run `after` milliseconds, `show` is called with a promise that
 * settles when `work` does, success or failure; a quicker `work` never calls it.
 */
export function afterClock<T>(work: Promise<T>, show: (until: Promise<void>) => void, after = TREE_PROGRESS_AFTER_MS): Promise<T> {
  const until = work.then(() => undefined, () => undefined);
  const timer = setTimeout(() => show(until), after);
  void until.then(() => clearTimeout(timer));
  return work;
}
