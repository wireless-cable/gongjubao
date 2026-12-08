/**
 * The Explorer's Git submenu (REQ-EDT-053, REQ-EDT-054).
 *
 * The reference implementation's same submenu carries twenty-two rows in eight groups; this
 * build contributed five. The table below is the contract, and `UT-EDT-053` reads the
 * manifest against it — here rather than in the manifest alone so that the *scope* of each
 * row is written down beside it, which is the half REQ-EDT-054 turns on.
 *
 * **`scope` is not decoration.** A `file` row acts on the resource that was clicked and is
 * given its URI by VS Code. A `repository` row acts on a whole repository, and REQ-EDT-054
 * says which: the innermost one containing that file, never `all[0]` and never every root.
 * A row added here without its scope being decided is a row that will pick the first
 * repository in a monorepo and say nothing about it.
 */

type MenuScope = 'file' | 'repository';

export interface ExplorerGitRow {
  /** The command id, without which the row must not exist at all (REQ-LOG-121). */
  command: string;
  /** `group@order`, as the manifest spells it. */
  group: string;
  scope: MenuScope;
}

