/**
 * What goes into the commit (REQ-CMT-012, REQ-CMT-020).
 *
 * The tri-state maths: a directory is checked when every file under it is, unchecked when
 * none is, and partial in between. A group's state is derived from its files, never
 * stored, so the two can never disagree.
 *
 * The included set is *the git index*, not a set this extension remembers. REQ-CMT-020
 * forbids any grouping persisted outside git, and its reason is sound: state the
 * extension invents can be lost independently of the user's work, and a checkbox that
 * disagrees with `git status` is worse than no checkbox. Checking a row stages it;
 * unchecking unstages it; a reload re-reads the index and the answer is unchanged. The one
 * exception is a click in flight (`assuming`), which lasts only until the next refresh.
 */

import { filesIn, type SectionId, type TreeNode } from './tree';

/**
 * A row's identity (REQ-CMT-023).
 *
 * A path is not enough. `git status` reports the index side and the working-tree side of
 * one file separately, so an `MM` file is two rows with one path — and keying by path
 * alone gave both rows the same answer: both rendered checked, and neither checkbox did
 * what its section said. The section is half the identity.
 */
export function rowKey(section: SectionId, path: string): string {
  return `${section}\u0000${path}`;
}

/**
 * What a checkbox can say (REQ-CMT-024).
 *
 * Two states, because `TreeItemCheckboxState` has two and no third glyph — and because
 * the third was unreachable anyway: Staged and Unstaged are the roots of the tree
 * (REQ-CMT-021), so every row under a group belongs to one section and reports that
 * section's answer. An unchecked descendant does not go grey in place; it moves to the
 * other section. Where REQ-CMT-012 called for `partial`, the answer is an empty box.
 */
type CheckState = 'checked' | 'unchecked';

/** A row's key; an `action` row is in no section and has none. */
const keyOf = (node: TreeNode): string | undefined =>
  node.section === undefined ? undefined : rowKey(node.section, node.path);

export class Inclusion {
  /** Rows whose content is in the index. Absence means not staged. */
  private included = new Set<string>();

  constructor(initial: Iterable<string> = []) {
    this.included = new Set(initial);
  }

  /**
   * Re-read from the index (REQ-CMT-020).
   *
   * The only way the set changes, except a click in flight (`assuming`) until the next refresh.
   * There is no remembered state to reconcile, so a file
   * staged in a terminal appears checked here on the next refresh, and one unstaged there
   * appears unchecked — which is what makes the checkbox observable from `git status`.
   */
  static fromIndex(entries: readonly { path: string; side: string }[]): Inclusion {
    return new Inclusion(
      entries
        .filter((entry) => entry.side === 'staged')
        .map((entry) => rowKey('staged', entry.path)),
    );
  }

  /**
   * The rows as a click asks for them, drawn until the next read of the index
   * replaces this. With the checkboxes managed here, a folder's click redrew only the folder:
   * its files kept their old box until git had run and the tree refreshed (measured 1.6 s with
   * a 0.5 s-per-file clean filter), so in a large repository the files looked as if they had not
   * followed. A new set, so the index-derived one is never changed in place.
   */
  assuming(files: readonly TreeNode[], included: boolean): Inclusion {
    const next = new Set(this.included);
    for (const file of files) {
      const key = keyOf(file);
      if (key === undefined) continue;
      if (included) next.add(key); else next.delete(key);
    }
    return new Inclusion(next);
  }

  isIncluded(node: TreeNode): boolean {
    const key = keyOf(node);
    return key !== undefined && this.included.has(key);
  }

  /** The workspace paths in the index, deduplicated — one path, however many rows. */
  get paths(): string[] {
    return [...new Set([...this.included].map((key) => key.split('\u0000')[1] as string))].sort();
  }

  /**
   * The state a row should render (REQ-CMT-024).
   *
   * A group is checked when every row under it is, and empty otherwise — derived, never
   * stored, so the two can never disagree (REQ-CMT-012). There is no third answer to
   * give: within a section every row reports the same thing, so a group is uniform by
   * construction, and the platform has no glyph for anything else.
   *
   * There are no mutators: the set is rebuilt from the index on every
   * refresh (REQ-CMT-020), which is the whole point of the index being the model.
   */
  stateOf(node: TreeNode): CheckState {
    if (node.kind === 'file') return this.isIncluded(node) ? 'checked' : 'unchecked';

    const files = filesIn(node);
    if (files.length === 0) return 'unchecked';
    return files.every((file) => this.isIncluded(file)) ? 'checked' : 'unchecked';
  }
}

