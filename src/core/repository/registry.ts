/**
 * The persisted repository registry (REQ-GIT-002).
 *
 * Records, per repository: where it is, whether discovery found it or a user added it,
 * and whether it is enabled. JSON or YAML, never XML (REQ-SET-004) — the reference implementation's
 * project-level VCS mapping file is the model worth taking, its serialisation is not.
 *
 * Windows gives one folder several spellings: `c:\w` from VS Code, `c:/w` from the walk, `C:/w` from git. They are one
 * entry here, which keeps the spelling of discovery, as the repositories are looked up by it.
 */

import { canonical, samePath, type DiscoveredRepository } from './discovery';

type RepositoryOrigin = 'discovered' | 'manual';

interface RegistryEntry {
  path: string;
  origin: RepositoryOrigin;
  enabled: boolean;
}

export interface Registry {
  version: 1;
  exclude: string[];
  repositories: RegistryEntry[];
}

export const EMPTY_REGISTRY: Registry = { version: 1, exclude: [], repositories: [] };

/**
 * Fold a discovery pass into the persisted registry.
 *
 * A user's decision outlives a scan: a repository they disabled stays disabled when
 * discovery finds it again, and one they added by hand is kept even when discovery
 * cannot see it — it may sit outside the workspace folders or behind an exclusion.
 * A discovered entry that has since vanished is dropped (REQ-GIT-007).
 */
export function reconcile(
  previous: Registry,
  discovered: readonly DiscoveredRepository[],
): Registry {
  const byPath = new Map(previous.repositories.map((entry) => [canonical(entry.path), entry]));
  const discoveredPaths = new Set(discovered.map((repository) => canonical(repository.root)));
  const repositories: RegistryEntry[] = [];

  for (const repository of discovered) {
    const existing = byPath.get(canonical(repository.root));
    repositories.push({
      path: repository.root,
      origin: existing?.origin ?? 'discovered',
      enabled: existing?.enabled ?? true,
    });
  }

  for (const entry of previous.repositories) {
    if (discoveredPaths.has(canonical(entry.path))) continue;
    // Keep what a user added; drop what discovery once found and no longer sees.
    if (entry.origin === 'manual') repositories.push({ ...entry });
  }

  repositories.sort((a, b) => a.path.localeCompare(b.path));
  return { version: 1, exclude: [...previous.exclude], repositories };
}

/** Only enabled repositories are scanned, watched or shown (REQ-GIT-002). */
export function activeRepositories(registry: Registry): RegistryEntry[] {
  return registry.repositories.filter((entry) => entry.enabled);
}

export function setEnabled(registry: Registry, path: string, enabled: boolean): Registry {
  return {
    ...registry,
    repositories: registry.repositories.map((entry) =>
      samePath(entry.path, path) ? { ...entry, enabled } : entry,
    ),
  };
}

/** Add a repository discovery missed, or re-add one a user removed. */
export function addManual(registry: Registry, path: string): Registry {
  if (registry.repositories.some((entry) => samePath(entry.path, path))) {
    return setEnabled(registry, path, true);
  }
  const repositories = [...registry.repositories, { path, origin: 'manual' as const, enabled: true }];
  repositories.sort((a, b) => a.path.localeCompare(b.path));
  return { ...registry, repositories };
}

/**
 * Parse a persisted registry defensively: it is a file a user may hand-edit, and a
 * malformed one must not stop the extension activating.
 */
export function parseRegistry(text: string): Registry {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ...EMPTY_REGISTRY };
  }
  if (typeof raw !== 'object' || raw === null) return { ...EMPTY_REGISTRY };

  const record = raw as Record<string, unknown>;
  const byPath = new Map<string, RegistryEntry>();
  if (Array.isArray(record.repositories)) {
    for (const item of record.repositories) {
      if (typeof item !== 'object' || item === null) continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.path !== 'string' || entry.path === '') continue;
      // An earlier version could save one folder in two spellings. What the user did to either of them stays.
      const other = byPath.get(canonical(entry.path));
      byPath.set(canonical(entry.path), {
        path: other?.path ?? entry.path,
        origin: entry.origin === 'manual' || other?.origin === 'manual' ? 'manual' : 'discovered',
        enabled: entry.enabled !== false && other?.enabled !== false,
      });
    }
  }

  const exclude = Array.isArray(record.exclude)
    ? record.exclude.filter((g): g is string => typeof g === 'string')
    : [];

  return { version: 1, exclude, repositories: [...byPath.values()] };
}

export function serialiseRegistry(registry: Registry): string {
  return `${JSON.stringify(registry, null, 2)}\n`;
}

/**
 * REQ-GIT-002's exclusion globs: the `repositories.exclude` setting and the registry's own
 * `exclude` list together. The registry's was written and read back but never applied.
 */
export function discoveryExcludes(setting: readonly string[] | undefined, registry: Registry): string[] {
  return [...new Set([...(setting ?? []), ...registry.exclude])];
}
