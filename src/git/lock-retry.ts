import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { textToChange } from '../repository/filesystem';
import { REFTABLE_MARKER_REFS } from '../core/repository/operation';
import { LOCK_RETRY_MS, continueRefusedOnLock, mayContinueAgain, refusedOnLock } from '../core/git/lock-retry';

/**
 * A mutation that found `index.lock` taken by **another program**, retried briefly (E2E-CNF-043).
 *
 * The executor's queue keeps this extension's own mutations apart (REQ-GIT-024), not another git
 * client's. A lock that stays (a crashed git's stale one) still fails, after about a second and a
 * half, with git's own message; a cancelled run is not repeated.
 *
 * `state` reads where the operation is (`operationState` and HEAD), or null when that is not certain. A `--continue`
 * runs again only when it is as before the first try: a sequence that made one commit and met the lock at the next one
 * would skip that one.
 */
export async function throughLock<R extends { exitCode: number; stderr: string }>(
  args: readonly string[], run: () => Promise<R>, signal: AbortSignal | undefined, state: () => Promise<string | null>,
): Promise<R> {
  const continues = mayContinueAgain(args);
  const before = continues ? await state() : null;
  for (const wait of LOCK_RETRY_MS) {
    const result = await run();
    const refused = continues ? before !== null && continueRefusedOnLock(args, result.exitCode, result.stderr) : refusedOnLock(args, result.exitCode, result.stderr);
    if (signal?.aborted || !refused) return result;
    await new Promise<void>((resolve) => { setTimeout(resolve, wait); });
    // Read after the wait: the other program may have moved HEAD in it.
    if (continues && (await state()) !== before) return result;
  }
  return run();
}

const absent = (error: NodeJS.ErrnoException): null => {
  if (error.code === 'ENOENT') return null;
  throw error;
};

/**
 * The operation heads and the sequencer's files of `gitDir` as one string, or null when they cannot be read for certain.
 * With the reftable format HEAD is a stand-in that names `.invalid`, and two of the heads are refs: `ref` asks git for
 * them, and answers null when git gave no answer.
 */
export async function operationState(gitDir: string, ref: (name: string) => Promise<string | null>): Promise<string | null> {
  try {
    const sequencer = (await readdir(join(gitDir, 'sequencer')).catch(absent)) ?? [];
    const names = ['HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', ...sequencer.sort().map((name) => `sequencer/${name}`)];
    const files = names.map((name) => [name, textToChange(join(gitDir, name))] as const);
    if (files.some(([, text]) => text === null)) return null;
    if (!files[0]?.[1]?.startsWith('ref: refs/heads/.invalid')) return JSON.stringify(files);
    const refs = await Promise.all(REFTABLE_MARKER_REFS.map(ref));
    return refs.includes(null) ? null : JSON.stringify([files, refs]);
  } catch {
    return null;
  }
}
