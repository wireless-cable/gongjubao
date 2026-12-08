import { LOCK_RETRY_MS, refusedOnLock } from '../core/git/lock-retry';

/**
 * A mutation that found `index.lock` taken by **another program**, retried briefly (E2E-CNF-043).
 *
 * The executor's queue keeps this extension's own mutations apart (REQ-GIT-024), not another git
 * client's. A lock that stays (a crashed git's stale one) still fails, after about a second and a
 * half, with git's own message; a cancelled run is not repeated.
 */
export async function throughLock<R extends { exitCode: number; stderr: string }>(
  args: readonly string[], run: () => Promise<R>, signal?: AbortSignal,
): Promise<R> {
  for (const wait of LOCK_RETRY_MS) {
    const result = await run();
    if (signal?.aborted || !refusedOnLock(args, result.exitCode, result.stderr)) return result;
    await new Promise<void>((resolve) => { setTimeout(resolve, wait); });
  }
  return run();
}
