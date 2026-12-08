/**
 * Which repository owns a path (REQ-GIT-031).
 *
 * The single place this decision is made. Every surface asks; none re-derives it,
 * because two implementations that disagree attribute the same file to two repositories
 * and no amount of UI polish recovers from that.
 */

import { contains, depth, leavesBase, normalisePath } from './paths';

export interface RepositoryRef {
  /** Workspace-relative root, e.g. `app` or `app/vendor/sdk`. `''` is the workspace root. */
  root: string;
  enabled?: boolean;
  /**
   * REQ-GIT-001/030: for a repository whose real root lies **above** the workspace
   * folder, where the folder sits inside it (`a/b/c/d`). Its `root` is then the folder's own
   * workspace path, and a path inside it is `offset/` plus the workspace-relative rest.
   */
  offset?: string;
}

/**
 * A repository-relative path as the workspace addresses it (REQ-GIT-030).
 *
 * For a containing repository a file above the folder is addressed by its plain
 * relative path from the folder, `../../../../x.txt`: no workspace directory can be named that,
 * so it cannot collide, and the resolver maps it back through the offset. null when there is no
 * such path.
 *
 * ponytail: only with one workspace folder (root `''`). With several, `name/../../x.txt` would
 * normalise away the folder's name, so files above the folder are not listed. Upgrade path: a
 * path form that keeps the folder, if several folders inside one repository show up.
 */
export function workspacePathOf(root: string, offset: string | undefined, path: string): string | null {
  if (!offset) return root === '' ? path : `${root}/${path}`;
  if (path.startsWith(`${offset}/`)) {
    const rest = path.slice(offset.length + 1);
    return root === '' ? rest : `${root}/${rest}`;
  }
  return root === '' ? relativeFrom(offset, path) : null;
}

/**
 * The inverse for git: a path relative to a repository's workspace root, back to
 * the path git expects. Through the offset of a containing repository; `normalisePath` folds a
 * file above the folder (`../../x.txt`) back in.
 */
export function repositoryPathFrom(offset: string | undefined, rest: string): string {
  return offset ? normalisePath(`${offset}/${rest}`) : rest;
}

/** `path` relative to the directory `from`, both repository-relative: `../../x.txt`. */
function relativeFrom(from: string, path: string): string {
  const base = from.split('/');
  const target = path.split('/');
  let shared = 0;
  while (shared < base.length && shared < target.length - 1 && base[shared] === target[shared]) shared++;
  return [...Array(base.length - shared).fill('..'), ...target.slice(shared)].join('/');
}

interface ResolverOptions {
  /** Windows and macOS default filesystems are case-insensitive. */
  caseSensitive?: boolean;
}

/**
 * Resolve to the innermost *enabled* repository containing the path.
 *
 * Innermost wins because a repository nested in another's working tree is an ordinary
 * independent repository (REQ-GIT-006): its files are its own, not its host's.
 */
export class PathResolver {
  private readonly roots: RepositoryRef[];
  private readonly caseSensitive: boolean;
  /**
   * The roots by comparable path, and every root's proper ancestors. `resolve` was a loop
   * over every root with three regex replaces per operand per root — 25 µs a call at 61
   * repositories, once per changed file on every refresh. Walking the path's own prefixes,
   * longest first, makes it O(depth) and keeps innermost-wins; the segment-boundary rule
   * (`app-legacy/x` is not in `app`) holds because only whole-segment prefixes are looked up.
   */
  private readonly byRoot = new Map<string, RepositoryRef>();
  private readonly ancestors = new Set<string>();

  constructor(repositories: readonly RepositoryRef[], options: ResolverOptions = {}) {
    this.caseSensitive = options.caseSensitive ?? true;
    // Deepest first, so the first containing root is the innermost one.
    this.roots = repositories
      .filter((repository) => repository.enabled !== false)
      .map((repository) => ({ ...repository, root: normalisePath(repository.root) }))
      .sort((a, b) => depth(b.root) - depth(a.root) || a.root.localeCompare(b.root));
    for (const repository of this.roots) {
      const key = this.key(repository.root);
      // The first in that order wins, as the loop's first match did.
      if (!this.byRoot.has(key)) this.byRoot.set(key, repository);
      for (let cut = key.lastIndexOf('/'); cut > 0; cut = key.lastIndexOf('/', cut - 1)) {
        this.ancestors.add(key.slice(0, cut));
      }
      if (key !== '') this.ancestors.add('');
    }
  }

  /** The comparable form of an already-normalised path. */
  private key(normalised: string): string {
    return this.caseSensitive ? normalised : normalised.toLowerCase();
  }

  resolve(path: string): RepositoryRef | null {
    return this.resolveKey(this.key(normalisePath(path)));
  }

  private resolveKey(key: string): RepositoryRef | null {
    // A path that climbs out of the workspace belongs to no repository in it — except a
    // containing repository's own file above the folder, which climbs out of the
    // folder and stays inside that repository.
    if (leavesBase(key)) {
      return this.roots.find((repository) => repository.root === '' && repository.offset !== undefined
        && !leavesBase(normalisePath(`${repository.offset}/${key}`))) ?? null;
    }
    for (let prefix = key; ; ) {
      const hit = this.byRoot.get(prefix);
      if (hit) return hit;
      if (prefix === '') return null;
      const cut = prefix.lastIndexOf('/');
      prefix = cut < 0 ? '' : prefix.slice(0, cut);
    }
  }

  /**
   * The path as git in the owning repository expects it: relative to that root.
   *
   * `owner`, a repository's workspace root, overrides the innermost-wins answer for the one path
   * that answer gets wrong: a submodule pointer is its **host's** entry, while its path is the
   * nested repository's root. Asked of the nested repository, Rollback would run
   * `restore -- <pointer path>` inside the submodule and Stage would run `add -- ''`.
   */
  toRepositoryPath(path: string, owner?: string): { repository: RepositoryRef; path: string } | null {
    const repository = owner === undefined ? this.resolve(path) : this.ownerOf(path, owner);
    if (!repository) return null;
    const target = normalisePath(path);
    const root = normalisePath(repository.root);
    const rest = root === '' ? target : target.slice(root.length + 1);
    return { repository, path: repositoryPathFrom(repository.offset, rest) };
  }

  /**
   * The enabled repository at `owner`, if the repository `path` resolves to is that one or lies
   * inside it. Through `resolve`, not by name, so a containing repository's path above the folder
   * (`../../../../top/sub`) is its own, and a path in some other repository is nobody's.
   */
  private ownerOf(path: string, owner: string): RepositoryRef | null {
    const repository = this.byRoot.get(this.key(normalisePath(owner)));
    const resolved = this.resolve(path);
    return repository && resolved && (resolved === repository || contains(repository.root, resolved.root)) ? repository : null;
  }

  /** Enabled roots, innermost first. */
  get repositories(): readonly RepositoryRef[] {
    return this.roots;
  }

  /**
   * Repositories nested directly or indirectly inside `root` (REQ-GIT-032).
   *
   * Their working trees are not their host's content, so the host's status output must
   * have them filtered out.
   */
  nestedWithin(root: string): RepositoryRef[] {
    const outer = normalisePath(root);
    return this.roots.filter(
      (repository) => repository.root !== outer && contains(outer, repository.root, this.caseSensitive),
    );
  }

  /**
   * Whether an entry spans a repository nested inside it.
   *
   * Git collapses untracked directories, so a host with a nested repository at
   * `app/vendor/sdk` reports `vendor/` — an entry that is partly the host's and partly
   * not. Verified against git 2.55: `status --porcelain` gives `?? vendor/`, while
   * `status --porcelain -uall` gives `?? vendor/sdk/`, the nested root exactly.
   * STATUS_ARGS in `core/git/invocation.ts` exists so the expanded form is always used;
   * this check is what keeps the collapsed form from leaking if it ever is not.
   */
  spansNestedRepository(path: string): boolean {
    return this.ancestors.has(this.key(normalisePath(path)));
  }

  /**
   * Drop entries a repository reported that actually belong to a repository nested
   * inside it (REQ-GIT-032).
   *
   * Without this the same edit appears twice: once correctly against the inner
   * repository, and once as untracked noise against the outer one.
   */
  filterOwnPaths(root: string, workspacePaths: readonly string[]): string[] {
    const owner = this.key(normalisePath(root));
    return workspacePaths.filter((path) => {
      const key = this.key(normalisePath(path));
      const resolved = this.resolveKey(key);
      if (resolved === null || this.key(resolved.root) !== owner) return false;
      // An entry that contains a nested repository is not wholly this repository's.
      return !this.spansNestedRepository(path);
    });
  }
}
