/**
 * The changes tree (REQ-CMT-010, REQ-CMT-013, REQ-CMT-014).
 *
 * One tree over the unified path space. Repository identity rides on the row as a badge
 * and never becomes a level, so a file at `app/vendor/sdk/client.ts` sits at that path
 * with an `sdk` badge — not under an `sdk` node the user must expand first.
 *
 * Pure, so the grouping, the collapsing and the section split are provable without a
 * tree view.
 */

import { relativeTo } from '../workspace/paths';
import { repositoryPathFrom } from '../workspace/resolve';
import type { ChangeStatus } from './decoration';
import type { SubmoduleState } from '../repository/status';

export interface ChangeEntry {
  /** Workspace-relative, as every surface addresses files (REQ-GIT-030). */
  path: string;
  status: ChangeStatus;
  /** Workspace-relative repository root, for the badge. */
  repository: string;
  /**
   * A containing repository's offset, the workspace folder's path inside it
   * (`a/b/c/d`), so `repositoryPathOf` can put it back.
   */
  offset?: string;
  /** Where a rename came from: a workspace path like `path`, with no offset applied. */
  originalPath?: string;
  /** Which side of the index this entry describes (REQ-CMT-021). */
  side: SectionId;
  /**
   * The raw unmerged code (`UU`, `AA`, `DU`, `UD`), for REQ-CNF-002's conflict type.
   *
   * Only present on a conflicted entry, and it is the only thing that distinguishes a
   * content conflict from an add/add or a delete/modify.
   */
  conflict?: string;
  /** REQ-GIT-032: present when the entry is a submodule pointer, not a file. */
  submodule?: SubmoduleState;
  /**
   * REQ-CMT-092: on a staged entry, the file also has unstaged changes, of this status; it
   * shows once, under Staged, with the – mark.
   */
  partial?: ChangeStatus;
}

/**
 * REQ-CMT-092: a file staged and changed again shows once, under Staged, marked
 * partly staged, instead of once in each section. The unstaged entry goes; its status stays on the staged one.
 * A conflict is never two-sided (REQ-CNF-001) and is left alone.
 */
export function partlyStagedOnce(entries: readonly ChangeEntry[]): ChangeEntry[] {
  const key = (entry: ChangeEntry) => `${entry.repository}\0${entry.path}`;
  const unstaged = new Map(entries.filter((entry) => entry.side === 'unstaged' && entry.status !== 'conflicted').map((entry) => [key(entry), entry]));
  const staged = new Set(entries.filter((entry) => entry.side === 'staged').map(key));
  return entries.flatMap((entry) => {
    if (entry.side === 'unstaged' && entry.status !== 'conflicted' && staged.has(key(entry))) return [];
    const rest = entry.side === 'staged' ? unstaged.get(key(entry)) : undefined;
    return [rest ? { ...entry, partial: rest.status } : entry];
  });
}

/**
 * The path git in the owning repository expects, from the workspace-relative one
 * (REQ-GIT-030 → REQ-GIT-034).
 *
 * The two path spaces meet here and nowhere else. Four surfaces wrote the conversion
 * inline as `repository === '' ? path : path.slice(repository.length + 1)`, and a
 * repository at the workspace root is the case that makes a wrong version look right —
 * its prefix is `''`, so every spelling agrees until a second folder is opened.
 */
export function repositoryPathOf(entry: Pick<ChangeEntry, 'path' | 'repository' | 'offset'>): string {
  // A containing repository's entry is addressed from the folder (`x.ts`,
  // `../../../../README.md`); git wants it from the real root. Without the offset every diff
  // from Changes asked git for `:x.ts`.
  return repositoryPathFrom(entry.offset, relativeTo(entry.repository, entry.path) ?? entry.path);
}

/**
 * REQ-CMT-021: Staged and Unstaged, reflecting the real index.
 *
 * A file can be in both: porcelain v2 reports the index side and the working-tree side
 * separately, and `MM` means staged changes plus further unstaged ones. Showing it once
 * would hide half of what would be committed.
 */
export type SectionId = 'conflicts' | 'staged' | 'unstaged' | 'unversioned' | 'ignored' | 'compared';

export interface TreeNode {
  /**
   * `action`: REQ-CNF-032's first row, Resolve Conflicts or Continue; `operation`: REQ-CNF-035's header above it. For
   * both, `path` is the repository's workspace path.
   */
  kind: 'section' | 'directory' | 'file' | 'action' | 'operation';
  /** Stable across rebuilds, so expansion and selection survive a refresh. */
  id: string;
  label: string;
  /** Workspace-relative path; empty for a section. */
  path: string;
  children: TreeNode[];
  entry?: ChangeEntry;
  /** Absent only on an `action` row, which is in no section. */
  section?: SectionId;
  /** REQ-CNF-032, REQ-CNF-033: which action an `action` row is. */
  action?: 'resolve' | 'continue';
  /** REQ-CNF-035: an `operation` row's second part, git's progress or the rewrite's. */
  description?: string;
  /** REQ-RWR-005: an `operation` row's rebase is this extension's Modify or Drop; its icon says which. */
  rewrite?: 'modify' | 'drop';
  /** REQ-CMT-080: a folder of more than FOLD_OVER changes starts folded; its count of changed files. */
  folded?: number;
}

/** REQ-CMT-080: a folder holding more than this many changed files starts folded. */
export const FOLD_OVER = 100;

/**
 * Mark the folders of more than FOLD_OVER changes, counted over all their descendants. A folded folder's id
 * gets a suffix: VS Code keeps the user's expansion per id and applies a row's own state only to an id it
 * has not seen, so a folder that crosses the bound starts folded, and one that stays over it keeps the
 * user's choice across a refresh.
 */
function fold(nodes: TreeNode[]): TreeNode[] {
  for (const node of nodes) {
    if (node.kind !== 'directory') continue;
    fold(node.children);
    const count = allNodes(node.children).filter((each) => each.kind === 'file').length;
    if (count > FOLD_OVER) {
      node.folded = count;
      node.id = `${node.id}#folded`;
    }
  }
  return nodes;
}

interface TreeOptions {
  /** A plain list rather than a directory tree (REQ-CMT-010). */
  flatten?: boolean;
  /** REQ-CMT-014: off by default. */
  showIgnored?: boolean;
  /**
   * REQ-CMT-010 permits this and requires it default to off. Even when on it groups
   * *within* the path tree; it never becomes a level above the paths.
   */
  groupByRepository?: boolean;
}

/** REQ-CMT-013: untracked files live in their own collapsible section. */
export const SECTION_LABELS: Record<SectionId, string> = {
  // REQ-CNF-034: the unmerged files, above Staged, while git reports any.
  conflicts: 'Conflicts',
  staged: 'Staged',
  unstaged: 'Unstaged',
  unversioned: 'Unversioned Files',
  ignored: 'Ignored Files',
  compared: 'Compared',
};

/** Display order: what must be resolved first (REQ-CNF-034), then what will be committed, then what will not. */
export const SECTION_ORDER: readonly SectionId[] = ['conflicts', 'staged', 'unstaged', 'unversioned', 'ignored'];

/**
 * Build the tree.
 *
 * Directory chains with a single child are collapsed into one row — `app/src/commit`
 * rather than three nested rows — which is what keeps a deep path readable and is what
 * the mockup shows.
 */
export function buildTree(entries: readonly ChangeEntry[], options: TreeOptions = {}): TreeNode[] {
  const visible = entries.filter((entry) => options.showIgnored || entry.status !== 'ignored');

  const bySection = new Map<SectionId, ChangeEntry[]>();
  for (const entry of visible) {
    bySection.set(entry.side, [...(bySection.get(entry.side) ?? []), entry]);
  }

  const sections: TreeNode[] = [];
  for (const id of SECTION_ORDER) {
    const members = bySection.get(id);
    if (!members || members.length === 0) continue;

    sections.push({
      kind: 'section',
      id: `section:${id}`,
      label: `${SECTION_LABELS[id]} (${members.length})`,
      path: '',
      section: id,
      children: fold(options.groupByRepository
        ? groupByRepository(members, id, options)
        : subtreeFor(members, id, options)),
    });
  }
  return sections;
}

/**
 * REQ-DIF-042: the files of a multi-file comparison, as the same directory tree (or flat list)
 * the working-tree sections use. `compared` is never in SECTION_ORDER: these rows are a
 * comparison's, not the index's, so nothing stages, unstages or checks them.
 */
export function comparedTree(entries: readonly ChangeEntry[], flatten = false): TreeNode[] {
  return fold(subtreeFor(entries, 'compared', { flatten }));
}

function subtreeFor(entries: readonly ChangeEntry[], section: SectionId, options: TreeOptions): TreeNode[] {
  return options.flatten ? flatList(entries, section) : directoryTree(entries, section);
}

function flatList(entries: readonly ChangeEntry[], section: SectionId): TreeNode[] {
  return [...entries]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((entry) => fileNode(entry, section, entry.path));
}

const fileNode = (entry: ChangeEntry, section: SectionId, label: string): TreeNode => ({
  kind: 'file',
  id: `${section}:${entry.path}`,
  label,
  path: entry.path,
  children: [],
  entry,
  section,
});

/** An intermediate mutable shape; collapsed and frozen into `TreeNode`s afterwards. */
interface Builder {
  name: string;
  directories: Map<string, Builder>;
  files: ChangeEntry[];
}

function directoryTree(entries: readonly ChangeEntry[], section: SectionId): TreeNode[] {
  const root: Builder = { name: '', directories: new Map(), files: [] };

  for (const entry of entries) {
    const segments = entry.path.split('/');
    segments.pop(); // the file name; the row label takes it from the entry's path
    let node = root;
    for (const segment of segments) {
      let next = node.directories.get(segment);
      if (!next) {
        next = { name: segment, directories: new Map(), files: [] };
        node.directories.set(segment, next);
      }
      node = next;
    }
    node.files.push(entry);
  }

  return emit(root, '', section);
}

function emit(node: Builder, prefix: string, section: SectionId): TreeNode[] {
  const out: TreeNode[] = [];

  for (const [name, child] of [...node.directories].sort(([a], [b]) => a.localeCompare(b))) {
    // Collapse a chain of single-child directories into one row.
    let label = name;
    let path = prefix === '' ? name : `${prefix}/${name}`;
    let current = child;
    while (current.files.length === 0 && current.directories.size === 1) {
      const [onlyName, only] = [...current.directories][0] as [string, Builder];
      label = `${label}/${onlyName}`;
      path = `${path}/${onlyName}`;
      current = only;
    }

    out.push({
      kind: 'directory',
      id: `${section}:${path}/`,
      label,
      path,
      section,
      children: emit(current, path, section),
    });
  }

  for (const entry of [...node.files].sort((a, b) => a.path.localeCompare(b.path))) {
    out.push(fileNode(entry, section, entry.path.split('/').at(-1) as string));
  }

  return out;
}

/**
 * The optional group-by-repository mode (REQ-CMT-010).
 *
 * Even here the repository is a wrapper around a path tree, and the paths inside remain
 * their real workspace-relative paths — the mode changes what is grouped, never what a
 * file is called.
 */
function groupByRepository(entries: readonly ChangeEntry[], section: SectionId, options: TreeOptions): TreeNode[] {
  const byRepository = new Map<string, ChangeEntry[]>();
  for (const entry of entries) {
    byRepository.set(entry.repository, [...(byRepository.get(entry.repository) ?? []), entry]);
  }

  return [...byRepository]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([repository, members]) => ({
      kind: 'directory' as const,
      id: `${section}:repo:${repository}`,
      label: repository === '' ? 'workspace' : repository,
      path: repository,
      section,
      children: subtreeFor(members, section, { ...options, groupByRepository: false }),
    }));
}

/** Every file node under a subtree, in display order. */
export function filesIn(node: TreeNode): TreeNode[] {
  // A compared row is a comparison's file, never the index's: staging, rollback and the
  // checkboxes must not reach it through a selection that includes one (REQ-DIF-042).
  if (node.section === 'compared') return [];
  if (node.kind === 'file') return [node];
  return node.children.flatMap(filesIn);
}

/** Every node, flattened, for lookups by id. */
export function allNodes(nodes: readonly TreeNode[]): TreeNode[] {
  return nodes.flatMap((node) => [node, ...allNodes(node.children)]);
}
