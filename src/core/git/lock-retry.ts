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

/**
 * Operations whose `--continue` may run again after a refusal on the lock. It commits the resolved files first, but it
 * can also run hooks and go on to the next commit of a sequence, so the refusal alone proves nothing: the caller also
 * compares the operation's state (`operationState`). `rebase` is not here. Its refusal and a `pre-commit` hook that
 * failed on the lock end with the same lines and the same exit code, and its merge backend can write its own files
 * before the commit.
 */
const CONTINUES = new Set(['merge', 'cherry-pick', 'revert']);

export function mayContinueAgain(args: readonly string[]): boolean {
  return args[1] === '--continue' && CONTINUES.has(args[0] ?? '');
}

/** The executor keeps no more of a run's stderr once it has this many characters. */
export const STDERR_MAX = 64 * 1024;

/**
 * Whether `--continue` ended on git's own refusal, before any hook. `git commit` takes the lock first and stops there,
 * so the refusal is the first line and git gives no other reason. A hook that printed the line itself comes before the
 * reason git then failed for. That reason is counted anywhere in a line, as a hook's last line can lack its newline, and
 * it can be missing from a stderr that was cut.
 */
export function continueRefusedOnLock(args: readonly string[], exitCode: number, stderr: string): boolean {
  if (exitCode !== 128 || !mayContinueAgain(args) || stderr.length >= STDERR_MAX) return false;
  return stderr.match(/(?:fatal|error): /g)?.length === 1 && INDEX_LOCK_BUSY.test(stderr.split('\n', 1)[0] ?? '');
}
