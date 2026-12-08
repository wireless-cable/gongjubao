import type { GitExecutor } from '../git/executor';
import { markerSizesOf } from '../core/conflicts/markers';

/**
 * Each path's `conflict-marker-size` (7 unless its attributes set one), the only size git writes and reads its
 * conflict markers at: one `git check-attr` for all of them, the paths relative to `root`. Every reader of markers in
 * a working file asks here, so none reads a size-10 file at 7.
 */
export async function markerSizes(git: GitExecutor, root: string, paths: readonly string[]): Promise<Map<string, number>> {
  if (paths.length === 0) return new Map();
  return markerSizesOf(await git.textOrNull(['check-attr', '-z', 'conflict-marker-size', '--', ...paths], { cwd: root }));
}

/** One path's size, 7 when git could not say. */
export async function markerSizeAt(git: GitExecutor, root: string, path: string): Promise<number> {
  return (await markerSizes(git, root, [path])).get(path) ?? 7;
}
