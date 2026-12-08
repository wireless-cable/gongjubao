/**
 * Turning the working-tree status into changes-tree entries (REQ-CMT-010, REQ-CMT-011).
 *
 * The bridge between what git reports and what the tree shows, kept pure and in one
 * place so the mapping is testable and no surface invents its own.
 */

import type { FileEntry, WorkingTreeStatus } from '../repository/status';
import { workspacePathOf, type PathResolver } from '../workspace/resolve';
import type { ChangeStatus } from './decoration';
import type { ChangeEntry } from './tree';

/**
 * Map one repository's status into workspace-relative entries.
 *
 * `repositoryPath` is the repository's workspace-relative root, and git's paths are
 * relative to it, so the two are joined to reach the one path space every surface uses
 * (REQ-GIT-030).
 *
 * The filtering is per repository against its own root, never over a pooled set:
 * git reports a nested working tree as untracked content of its host, and that entry
 * does resolve to the inner repository — so pooling first and filtering after re-admits
 * exactly what REQ-GIT-032 excludes.
 */
export function entriesFor(
  repositoryPath: string,
  status: WorkingTreeStatus,
  resolver: PathResolver,
  /** A containing repository's offset: its changes above the folder are not listed. */
  offset?: string,
): ChangeEntry[] {
  // A containing repository lists every change, above the folder too, except
  // where no workspace path can name it (see `workspacePathOf`).
  const entries = status.entries.filter((entry) => workspacePathOf(repositoryPath, offset, entry.path) !== null);
  const workspacePaths = entries.map((entry) => workspacePathOf(repositoryPath, offset, entry.path) as string);
  const own = new Set(resolver.filterOwnPaths(repositoryPath, workspacePaths));

  const out: ChangeEntry[] = [];
  entries.forEach((entry, index) => {
    const path = workspacePaths[index] as string;
    // REQ-GIT-032: the one entry a nested repository may have in its host is the gitlink
    // itself, and its path *is* the nested repository's root — which the resolver hands to
    // the nested repository, so without this the host's pointer change was dropped and a
    // superproject could not commit a submodule bump from the tree.
    const pointer = entry.submodule !== undefined && resolver.resolve(path)?.root === path;
    if (!own.has(path) && !pointer) return;

    const base = {
      path,
      repository: repositoryPath,
      ...(offset ? { offset } : {}),
      ...(entry.originalPath !== undefined
        ? { originalPath: workspacePathOf(repositoryPath, offset, entry.originalPath) ?? entry.originalPath }
        : {}),
      ...(entry.submodule !== undefined ? { submodule: entry.submodule } : {}),
    };

    if (entry.unstaged === 'untracked') {
      out.push({ ...base, status: 'unversioned', side: 'unversioned' });
      return;
    }
    if (entry.unstaged === 'ignored') {
      out.push({ ...base, status: 'ignored', side: 'ignored' });
      return;
    }

    // A conflict is one unresolved file, not a staged change plus an unstaged one
    // (REQ-CNF-001). git reports both sides of an unmerged entry as `unmerged`, so the
    // two-sided rule below emitted every conflict **twice** — a merge conflicting in three
    // files listed six rows, and REQ-CNF-001's acceptance says exactly three. The
    // REQ-CMT-021 argument does not apply here: there is no staged side to commit, because
    // git refuses to commit at all while the entry is unmerged. REQ-CNF-034: in a
    // Conflicts section of its own, no longer among the ordinary changes of Unstaged.
    if (entry.staged === 'unmerged' || entry.unstaged === 'unmerged') {
      out.push({
        ...base,
        status: 'conflicted',
        side: 'conflicts',
        ...(entry.conflict !== undefined ? { conflict: entry.conflict } : {}),
      });
      return;
    }

    // REQ-CMT-021: the two sides are separate, and a file may be in both. `MM` means
    // staged changes plus further unstaged ones, and showing it once would hide half of
    // what a commit would include.
    if (entry.staged !== 'unmodified') {
      out.push({ ...base, status: sideStatus(entry.staged, 'staged'), side: 'staged' });
    }
    if (entry.unstaged !== 'unmodified') {
      out.push({ ...base, status: sideStatus(entry.unstaged, 'unstaged'), side: 'unstaged' });
    }
  });
  return out;
}

/**
 * One side of the XY pair, reduced to the status the row shows.
 *
 * Which side matters for a delete: on the index side it is a recorded intention, on the
 * working-tree side the file is simply gone and a checkout brings it back. REQ-CMT-011
 * lists them as separate statuses for exactly that reason.
 */
function sideStatus(state: FileEntry['staged'], side: 'staged' | 'unstaged'): ChangeStatus {
  switch (state) {
    case 'unmerged':
      return 'conflicted';
    case 'added':
      return 'added';
    case 'renamed':
      return 'renamed';
    case 'copied':
      return 'copied';
    case 'deleted':
      return side === 'staged' ? 'deleted' : 'missing';
    default:
      return 'modified';
  }
}

/**
 * The label to put on a changed row so its repository is readable (REQ-GIT-038).
 *
 * **Only when there is something to tell apart.** With changes in one repository, naming it on
 * every row is noise that says nothing — and REQ-GIT-033 is emphatic that repository identity
 * is a decoration and never a level, so this stays a suffix on a row rather than a parent of
 * one. `changes.groupByRepository` already serves anyone who wants the grouping.
 *
 * The symptom: *"the commit entries are already tree based, but they currently
 * don't reflect to which Repository each item belongs to"*. It was reflected — in the tooltip,
 * which satisfies REQ-GIT-033's letter and is invisible until the pointer rests on the row.
 *
 * `null` rather than an empty string, so a caller cannot append nothing and leave a stray
 * separator behind.
 */
export function repositoryBadge(
  repositories: number,
  entry: ChangeEntry,
  labelOf: (repositoryPath: string) => string,
): string | null {
  if (repositories < 2) return null;
  return labelOf(entry.repository);
}

/**
 * How many repositories have changes, for `repositoryBadge`: counted once per refresh, not per row (per row it made a Changes draw quadratic, 18.7 s at 20 000 changed files).
 */
export function repositoryCount(entries: readonly ChangeEntry[]): number {
  return new Set(entries.map((each) => each.repository)).size;
}

/**
 * REQ-CMT-100: the number on the activity bar's icon, counted as VS Code's Git counts its Source Control
 * badge (`git.countBadge: all`): each repository's merge, staged and working-tree rows, so a file staged and changed
 * again counts twice, a conflicted file once, an untracked file once and an ignored file not at all.
 */
export function changeCount(statuses: readonly { readonly entries: readonly { staged: string; unstaged: string; conflict?: string }[] }[]): number {
  let count = 0;
  for (const status of statuses) {
    for (const entry of status.entries) {
      if (entry.conflict) count += 1;
      else count += (entry.staged !== 'unmodified' && entry.staged !== 'ignored' ? 1 : 0)
        + (entry.unstaged !== 'unmodified' && entry.unstaged !== 'ignored' ? 1 : 0);
    }
  }
  return count;
}
