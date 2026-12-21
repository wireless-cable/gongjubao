/**
 * The files of the Changes view as one list (REQ-DIF-127): which file Next or Previous Change opens past the last or
 * first change of a file.
 *
 * Staging a file moves its row to another section, so the order is kept from when the user opened a comparison, and a
 * step goes to the nearest file of it that the view still shows. Files are matched by repository and path: a row's id
 * holds its section.
 */

import { repositoryPathOf, type TreeNode } from './tree';

export interface WalkFile {
  /** The repository's workspace path, as `ChangeEntry.repository`. */
  readonly repository: string;
  /** The path git in that repository expects. */
  readonly path: string;
  /** The workspace path, which names the file to the user. */
  readonly label: string;
  /** Why no comparison opens on it, known from its row. */
  readonly skip?: 'conflict' | 'submodule' | 'ignored';
  /** Nothing of it is left to stage. */
  readonly staged: boolean;
}

const same = (a: Pick<WalkFile, 'repository' | 'path'>, b: Pick<WalkFile, 'repository' | 'path'>): boolean =>
  a.repository === b.repository && a.path === b.path;
const keyOf = (file: WalkFile): string => `${file.repository}\0${file.path}`;

/** The files of these file rows, in their order. A file with two rows (deleted in the index, there again untracked) is one. */
export function filesToWalk(rows: readonly TreeNode[]): WalkFile[] {
  const files = new Map<string, WalkFile>();
  for (const { entry } of rows) {
    if (!entry) continue;
    const skip = entry.status === 'conflicted' ? 'conflict' : entry.submodule ? 'submodule' : entry.status === 'ignored' ? 'ignored' : undefined;
    const file: WalkFile = {
      repository: entry.repository, path: repositoryPathOf(entry), label: entry.path,
      ...(skip ? { skip } : {}), staged: entry.side === 'staged' && entry.partial === undefined,
    };
    const before = files.get(keyOf(file));
    files.set(keyOf(file), before ? { ...before, staged: before.staged && file.staged } : file);
  }
  return [...files.values()];
}

/** The order kept, with each file that came to the list since put after the file above it. */
export function keepOrder(kept: readonly WalkFile[], now: readonly WalkFile[]): WalkFile[] {
  const order = [...kept];
  const known = new Set(kept.map(keyOf));
  now.forEach((file, at) => {
    if (known.has(keyOf(file))) return;
    const above = now[at - 1];
    order.splice(above ? order.findIndex((each) => same(each, above)) + 1 : 0, 0, file);
  });
  return order;
}

/** The files after (`1`) or before (`-1`) `from` in `order` that are still in the list, nearest first, as their rows are now. */
export function filesFrom(order: readonly WalkFile[], now: readonly WalkFile[], from: Pick<WalkFile, 'repository' | 'path'>, direction: 1 | -1): WalkFile[] {
  const at = order.findIndex((each) => same(each, from));
  if (at < 0) return [];
  const rest = direction === 1 ? order.slice(at + 1) : order.slice(0, at).reverse();
  const rows = new Map(now.map((file) => [keyOf(file), file]));
  return rest.flatMap((file) => rows.get(keyOf(file)) ?? []);
}
