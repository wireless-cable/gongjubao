/**
 * Dispatching an operation to the repositories its files actually live in
 * (REQ-GIT-034, REQ-GIT-035).
 *
 * A repository with nothing in the set is not visited, not locked and not refreshed.
 * Touching it would take its `index.lock` for no reason and make an unrelated repository
 * look busy.
 */

import type { PathResolver, RepositoryRef } from './resolve';

interface RepositoryBatch {
  repository: RepositoryRef;
  /** Workspace-relative, as every surface addresses them. */
  workspacePaths: string[];
  /** Repository-relative, as git expects them. */
  repositoryPaths: string[];
}

interface FanOut {
  batches: RepositoryBatch[];
  /** Paths belonging to no enabled repository — reported, never silently dropped. */
  unresolved: string[];
}

/**
 * `owners` names the repository for a path whose innermost repository is not its owner: a
 * submodule pointer, which belongs to its host. Keyed by workspace path.
 */
export function fanOut(resolver: PathResolver, paths: readonly string[], owners?: ReadonlyMap<string, string>): FanOut {
  const byRoot = new Map<string, RepositoryBatch>();
  const unresolved: string[] = [];

  for (const path of paths) {
    const resolved = resolver.toRepositoryPath(path, owners?.get(path));
    if (!resolved) {
      unresolved.push(path);
      continue;
    }
    const key = resolved.repository.root;
    const batch = byRoot.get(key) ?? {
      repository: resolved.repository,
      workspacePaths: [],
      repositoryPaths: [],
    };
    batch.workspacePaths.push(path);
    batch.repositoryPaths.push(resolved.path);
    byRoot.set(key, batch);
  }

  const batches = [...byRoot.values()].sort((a, b) => a.repository.root.localeCompare(b.repository.root));
  return { batches, unresolved };
}

