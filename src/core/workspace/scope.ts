/**
 * Repository scope as a filter, never a container (REQ-TW-004).
 *
 * Every surface shows all enabled repositories combined by default. A scope narrows what
 * is listed and nothing else: applying it must not change the shape of a tree, and
 * clearing it must restore the combined view exactly. No surface may make the user pick
 * a repository before it shows anything.
 */

import { samePath } from '../repository/discovery';

/**
 * A set, not a repository (REQ-TW-021).
 *
 * This was one `root` until the log had to follow a multiple selection. The narrowed variant
 * carries the whole selection, and `all` stays a distinct state rather than "every root listed"
 * — the difference matters when a repository is added: `all` picks it up, an enumerated set
 * deliberately does not.
 */
export type RepositoryScope = { kind: 'all' } | { kind: 'repositories'; roots: readonly string[] };

export const ALL_REPOSITORIES: RepositoryScope = { kind: 'all' };

/** A scope over the roots given, or the combined view when there are none. */
/**
 * REQ-LOG-106: what a Worktrees row scopes to — a heading (`root` only) or a worktree (`path` too).
 *
 * The scope holds **workspace paths**, which the Repositories view's rows carry; a Worktrees row
 * carries filesystem paths, and an absolute path is no repository's workspace path (the large
 * reference repository's is `''`). So the Changes, which filter on it exactly, emptied, and the
 * Log, which falls back to every repository, reloaded what it showed. The worktree's
 * own repository when it is open, else the one whose list it is on; nothing open, the combined view.
 */
export function worktreeScope(
  picked: { readonly root: string; readonly path?: string } | undefined,
  repositories: readonly { readonly root: string; readonly workspacePath: string }[],
): RepositoryScope {
  if (!picked) return ALL_REPOSITORIES;
  const { path } = picked;
  const own = path === undefined ? undefined : repositories.find((repository) => samePath(repository.root, path));
  const owner = own ?? repositories.find((repository) => repository.root === picked.root);
  return owner ? scopeOf([owner.workspacePath]) : ALL_REPOSITORIES;
}

export function scopeOf(roots: readonly string[]): RepositoryScope {
  return roots.length === 0 ? ALL_REPOSITORIES : { kind: 'repositories', roots: [...roots] };
}

/**
 * The one repository a scope names, or `null`.
 *
 * `null` for the combined view *and* for a selection of several — every caller of this asks
 * "which repository am I in", and a two-repository selection has no answer to that. The
 * surfaces that can show more than one ask `scopeRoots` instead.
 */
export function scopeRoot(scope: RepositoryScope): string | null {
  return scope.kind === 'repositories' && scope.roots.length === 1 ? scope.roots[0]! : null;
}

/** Every root a scope selects, resolved against what exists. */
export function scopeRoots(scope: RepositoryScope, all: readonly string[]): readonly string[] {
  return scope.kind === 'all' ? all : all.filter((root) => scope.roots.includes(root));
}

/**
 * The repositories a surface should read, given the scope's resolved roots.
 *
 * Shared rather than written twice, because both callers depend on the *same* fallback:
 * nothing selected, or a selection that matches nothing that exists, means **every**
 * repository. The log and the log's comparison commands have to agree about which repository
 * a right-click was in, and a second copy of this rule is a second answer waiting to differ.
 */
export function repositoriesInScope<T extends { readonly workspacePath: string }>(
  all: readonly T[],
  selected: readonly string[] | null,
): readonly T[] {
  if (selected === null) return all;
  const chosen = all.filter((repository) => selected.includes(repository.workspacePath));
  return chosen.length > 0 ? chosen : all;
}

/** Whether two scopes select the same thing — the guard on a change event. */
export function sameScope(left: RepositoryScope, right: RepositoryScope): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind !== 'repositories' || right.kind !== 'repositories') return true;
  return left.roots.length === right.roots.length
    && left.roots.every((root, index) => root === right.roots[index]);
}

/**
 * Filter rows to the scope.
 *
 * A filter, so the caller keeps whatever shape it had: the same items in the same order,
 * minus the ones outside the scope.
 */
export function applyScope<T>(
  items: readonly T[],
  scope: RepositoryScope,
  rootOf: (item: T) => string | null,
): T[] {
  if (scope.kind === 'all') return [...items];
  return items.filter((item) => {
    const root = rootOf(item);
    return root !== null && scope.roots.includes(root);
  });
}

/** A scope naming a repository that no longer exists falls back to the combined view. */
export function reconcileScope(scope: RepositoryScope, roots: readonly string[]): RepositoryScope {
  if (scope.kind === 'all') return scope;
  // The survivors, not all-or-nothing: closing one folder of a two-repository selection must
  // leave the other selected, and only an empty remainder falls back to the combined view.
  const kept = scope.roots.filter((root) => roots.includes(root));
  // The same scope back when nothing was dropped, so a reconcile that changes nothing cannot
  // look like a change to anything watching it.
  return kept.length === scope.roots.length ? scope : scopeOf(kept);
}

/** The label for a scope picker; the combined view is the default and says so. */
export function describeScope(scope: RepositoryScope, labelOf: (root: string) => string): string {
  if (scope.kind === 'all') return 'All repositories';
  if (scope.roots.length === 1) return labelOf(scope.roots[0]!);
  return `${scope.roots.length} repositories`;
}

/**
 * Narrow a list to a search (REQ-TW-013).
 *
 * The extension provides this rather than the platform: `TreeViewOptions` exposes no find
 * or filter option — checked against the `@types/vscode` typings — so the workbench's
 * type-ahead is the only built-in affordance, and it is keyboard-only and undiscoverable.
 *
 * Case-insensitive substring, not a fuzzy match. A repository list is short and its names
 * are paths the user already knows; fuzzy matching would put `app/vendor/sdk` above `sdk`
 * for the query `sdk`, which is a worse answer confidently given.
 *
 * An empty query is not a filter. `search([...], '')` returning nothing would make the
 * search box look broken the instant it is cleared.
 */
export function searchList<T>(items: readonly T[], query: string, labelOf: (item: T) => string): T[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...items];
  return items.filter((item) => labelOf(item).toLowerCase().includes(needle));
}

/**
 * The repository a command was invoked on, when it was invoked on one (REQ-TW-016).
 *
 * A `view/item/context` command receives the tree element; the *same* command in a view
 * title bar receives nothing, and several of these commands already take a branch name or a
 * commit hash as their first argument. Handing a `Repository` to `merge(branch?)` is exactly
 * the defect this project has now recorded twice — WP-3.9's duplicate `compareThreeVersions`
 * registration and WP-3.7's reuse of `showDiff` — so the shape is checked rather than
 * assumed, once, here.
 *
 * The root must be one the manager knows. An object that merely *has* a `root` string is not
 * evidence of anything: the check is identity against the current set, so a foreign argument
 * cannot select a repository by accident.
 */
export function repositoryRootOf(value: unknown, roots: readonly string[]): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const root: unknown = (value as { root?: unknown }).root;
  return typeof root === 'string' && roots.includes(root) ? root : null;
}

/**
 * Order a list by the label a row shows (REQ-TW-023).
 *
 * **By the label, and that is the whole point.** *"Repositories
 * need to be ordered by name"*, not in *discovery walk* order — but the
 * obvious fix is a trap: the registry is already sorted, by absolute **path**, while the view
 * shows the workspace-relative identity of REQ-GIT-031. Sorting the registry harder moves no
 * row at all, because the two are different strings.
 *
 * `localeCompare` rather than `<`, so `Mango` falls between `alpha` and `zebra` where a
 * reader would put it rather than where its code points do.
 */
export function orderByLabel<T>(items: readonly T[], labelOf: (item: T) => string): T[] {
  return [...items].sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
}

/**
 * What a command was invoked on, as identifiers (REQ-BRN-071, REQ-GIT-034).
 *
 * **Three surfaces invoke the branch commands and they pass three different things.** A row
 * in the Repositories view is `{ root }`, an absolute path. A row in the *changes* tree is a
 * file, and what identifies its repository is `entry.repository` — the workspace-relative root
 * every surface addresses (REQ-GIT-030). A multi-selection is an array of either.
 *
 * The kinds stay apart rather than being coerced to one, because an absolute root and a
 * workspace-relative path can be the same string — `''` is the workspace root, and a relative
 * path on Windows is not obviously either. Letting the caller resolve each by its own kind
 * removes the guess.
 *
 * Order is the order they were given, deduplicated: ten changed files in one repository are
 * one repository, and REQ-GIT-034's fan-out is over repositories, not over rows.
 */
interface InvocationTarget {
  readonly kind: 'root' | 'workspacePath';
  readonly value: string;
}

export function invocationTargets(candidates: readonly unknown[]): InvocationTarget[] {
  const seen = new Set<string>();
  const out: InvocationTarget[] = [];
  const add = (kind: InvocationTarget['kind'], value: string): void => {
    const key = `${kind}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, value });
  };

  for (const candidate of candidates) {
    if (typeof candidate !== 'object' || candidate === null) continue;
    const root: unknown = (candidate as { root?: unknown }).root;
    if (typeof root === 'string') {
      add('root', root);
      continue;
    }
    const repository: unknown = (candidate as { entry?: { repository?: unknown } }).entry?.repository;
    if (typeof repository === 'string') add('workspacePath', repository);
  }
  return out;
}
