/**
 * Bounded argument lists for commands that take a path list (REQ-GIT-022).
 *
 * Windows caps a command line at 32 767 characters, and exceeding it fails the spawn
 * outright rather than degrading, so a 20 000-file stage must either be chunked or
 * handed to git through a file.
 */

/** Conservative ceiling, leaving room for the executable path and the environment. */
export const DEFAULT_LIMIT = 30_000;

/** `--pathspec-from-file` arrived in git 2.25 (add, restore, reset, checkout, commit); `stash push` and `rm` took it in 2.26 (measured on built 2.25.0 and 2.26.0). */
export const PATHSPEC_FROM_FILE_SINCE = { major: 2, minor: 25 } as const;

/** `git rm` took `--pathspec-from-file` only in 2.26 (measured on 2.25.0 and 2.26.0). */
export const RM_PATHSPEC_FROM_FILE_SINCE = { major: 2, minor: 26 } as const;

import { atLeast, type GitVersion } from './version';

export { atLeast, parseVersion, type GitVersion } from './version';

export function supportsPathspecFromFile(version: GitVersion | null, since: { readonly major: number; readonly minor: number } = PATHSPEC_FROM_FILE_SINCE): boolean {
  return atLeast(version, since);
}

const size = (arg: string) => Buffer.byteLength(arg, 'utf8') + 1; // +1 for the separator

/**
 * Split `paths` into batches whose argv stays under `limit`.
 *
 * A single path longer than the budget still gets its own batch: the alternative is
 * dropping it, and a spawn that fails loudly beats a stage that silently skips a file.
 */
export function chunkPaths(
  prefix: readonly string[],
  paths: readonly string[],
  limit = DEFAULT_LIMIT,
): string[][] {
  const overhead = prefix.reduce((n, arg) => n + size(arg), 0);
  const budget = limit - overhead;
  if (paths.length === 0) return [];

  const batches: string[][] = [];
  let current: string[] = [];
  let used = 0;

  for (const path of paths) {
    const cost = size(path);
    if (current.length > 0 && used + cost > budget) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(path);
    used += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * How a path list should be delivered: in one go, through a pathspec file, or chunked.
 *
 * A pathspec file is preferred whenever git supports it, because it is one invocation
 * rather than many — which matters for a mutating command, where each extra invocation
 * is another chance to interleave with something else.
 */
type Delivery =
  | { kind: 'inline'; batches: string[][] }
  | { kind: 'pathspec-file'; paths: readonly string[] };

export function planDelivery(
  prefix: readonly string[],
  paths: readonly string[],
  version: GitVersion | null,
  limit = DEFAULT_LIMIT,
  since: { readonly major: number; readonly minor: number } = PATHSPEC_FROM_FILE_SINCE,
): Delivery {
  const batches = chunkPaths(prefix, paths, limit);
  if (batches.length > 1 && supportsPathspecFromFile(version, since)) {
    return { kind: 'pathspec-file', paths };
  }
  return { kind: 'inline', batches };
}
