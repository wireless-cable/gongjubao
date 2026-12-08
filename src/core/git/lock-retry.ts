/**
 * When a mutation that met another program's `index.lock` may be run again (E2E-CNF-043). Pure;
 * the loop that waits and repeats is `src/git/lock-retry.ts`.
 *
 * Measured: Save and Stage writes the file, and VS Code's built-in Git, refreshing on
 * that write, held `index.lock` for the moment our `git add` ran; add failed with "Unable to create
 * '…/index.lock': File exists" in 3 of 20 runs, with our own queue empty.
 */

/**
 * git's refusal when another process holds the index lock: a `fatal:` line of its own, so a path
 * that contains the words (an autocrlf warning names the file) does not match.
 */
const INDEX_LOCK_BUSY = /^fatal: Unable to create '[^']*index\.lock': File exists/m;
/**
 * Mutations that take `index.lock` before they change anything, so a refused one has done nothing
 * to repeat. `stash`, which can meet the lock after writing its commit, is not on the list.
 */
const LOCK_FIRST = new Set(['add', 'rm', 'update-index', 'reset', 'restore', 'apply', 'commit']);
/** The waits between attempts: about 1.5 s in all, far past a status refresh's few milliseconds. */
export const LOCK_RETRY_MS: readonly number[] = [50, 100, 200, 400, 800];

/** Whether a run of `args` that ended with `exitCode` and `stderr` was git refusing on the lock, and safe to repeat. */
export function refusedOnLock(args: readonly string[], exitCode: number, stderr: string): boolean {
  return exitCode === 128 && LOCK_FIRST.has(args[0] ?? '') && INDEX_LOCK_BUSY.test(stderr);
}
