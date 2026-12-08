/**
 * One refresh per repository at a time (REQ-GIT-086).
 *
 * A refresh asked for while one runs is not started beside it and does not cancel it: it waits for
 * the running one to end, then runs once, and every ask made in the meantime shares that one run.
 * So a `git status` slower than the watcher's 1.5 s window still finishes (if the next event cancelled
 * it, it would never finish while edits kept arriving), and a caller that asks after its own write
 * is answered by a run that started after the write.
 */
export function oneAtATime<K>(run: (key: K) => Promise<void>): (key: K) => Promise<void> {
  const running = new Map<K, Promise<void>>();
  const queued = new Map<K, Promise<void>>();

  const start = (key: K): Promise<void> => {
    const current = run(key).finally(() => {
      if (running.get(key) === current) running.delete(key);
    });
    running.set(key, current);
    return current;
  };

  return (key) => {
    const waiting = queued.get(key);
    if (waiting) return waiting;
    const current = running.get(key);
    if (!current) return start(key);
    // The running one's failure is its own caller's to report; this ask still gets its run.
    const next = current.catch(() => undefined).then(() => {
      queued.delete(key);
      return start(key);
    });
    queued.set(key, next);
    return next;
  };
}
