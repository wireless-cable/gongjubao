/**
 * A tree drawn as a webview page, shared by the Changes view and the Branches and Worktrees views.
 * Pure: which rows are visible, each row's place for a screen reader, what a row hands VS Code's
 * webview context menu, and the messages between page and host, checked at the boundary (REQ-ARC-031).
 */

import { isAnswer, type FromQuestion } from './question';

/** One visible row of any tree. */
export interface VisibleRow<T> {
  node: T;
  /** 1 at the top level, as `aria-level`. */
  level: number;
  /** `aria-posinset` and `aria-setsize`: the row's place among its siblings. */
  position: number;
  siblings: number;
  /** null for a row with nothing under it. */
  expanded: boolean | null;
}

/** The rows a reader sees, top to bottom: a closed row's children are not visible. */
export function visibleRows<T>(roots: readonly T[], isExpanded: (node: T) => boolean, childrenOf: (node: T) => readonly T[] = (node) => (node as { children: readonly T[] }).children,
  expandable: (node: T) => boolean = (node) => childrenOf(node).length > 0): VisibleRow<T>[] {
  const rows: VisibleRow<T>[] = [];
  const walk = (nodes: readonly T[], level: number) => {
    nodes.forEach((node, index) => {
      const expanded = expandable(node) ? isExpanded(node) : null;
      rows.push({ node, level, position: index + 1, siblings: nodes.length, expanded });
      if (expanded) walk(childrenOf(node), level + 1);
    });
  };
  walk(roots, 1);
  return rows;
}

/**
 * What a row hands VS Code's webview context menu (`data-vscode-context`): `viewItem`, so the menus' `when` clauses
 * read as they did on the tree, and `rowId`, by which a command finds the row again. The browser's Cut, Copy and
 * Paste are left out, as a tree row has none.
 */
export function rowContext(id: string, viewItem: string): Record<string, string | boolean> {
  return { webviewSection: 'row', viewItem, rowId: id, preventDefaultContextMenuItems: true };
}

/** A command's first argument when it came from a tree page's menu or row action: the row's id. */
export function rowIdOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const { webviewSection, rowId } = value as { webviewSection?: unknown; rowId?: unknown };
  return webviewSection === 'row' && typeof rowId === 'string' ? rowId : null;
}

/**
 * How a page's rows are picked.
 * - `select`: as a VS Code tree (the Changes view): a click selects and opens, arrows move the selection.
 * - `choose`: a click, Space or Enter chooses a row or, chosen, unchooses it; Ctrl+click and
 *   Ctrl+Space add or remove one; Shift extends; arrows move only the focus; Escape unchooses them all.
 *   `single` keeps at most one chosen (Worktrees).
 */
export type PickMode = 'select' | 'choose' | 'single';

/** One row as a page draws it; built by the host from the tree's own item, so the words are the tree's. */
export interface TreeRow {
  id: string;
  level: number;
  position: number;
  siblings: number;
  expanded: boolean | null;
  label: string;
  description: string;
  tooltip: string;
  /** What a screen reader reads for the row. */
  name: string;
  viewItem: string;
  /** The page's own glyph (`icons.ts`), or null. */
  icon: string | null;
  /** The glyph's theme colour id, else null for the text's colour. */
  iconColour: string | null;
  /** The label's theme colour id (REQ-BRN-085's *gone* warning), else null. */
  labelColour: string | null;
  /** The label, all of it, in the list's highlight (the current branch; DESIGN.md D13's action rows). */
  highlight: boolean;
  /** In `choose` mode: whether the row can be chosen; a row that cannot opens or expands on a click instead. */
  choosable: boolean;
  /** Whether the row has a click command of its own (a Changes file; a failed remote's Retry). */
  opens: boolean;
  /** What the row adds to its menu context (`rowContext`), for the menus' `when` clauses. */
  context?: Readonly<Record<string, string>>;
  /** The row stays at the top of the list while its rows scroll under it (the Changes view's roots, REQ-CMT-105). */
  pin?: boolean;
  /** A file's status letter at the right end in its theme colour, its name in that colour; `struck` for a deletion. */
  status?: { badge: string; colour: string; label: string; struck?: boolean } | null;
}

/** A row's action on hover and keyboard focus. */
/** `text`: drawn as that word on a button instead of the glyph (the operation header's Abort). */
export interface RowAction { command: string; icon: string; title: string; text?: string }

/** What the page shows when there are no rows, its words localised by the host. */
export interface EmptyText { text: string; detail?: string; links: { label: string; command: string }[] }

export interface ToTreePage<R extends TreeRow = TreeRow> {
  type: 'rows';
  rows: R[];
  /**
   * The row actions by `viewItem`, once a message rather than on every row: on every row they were 2.1 MB of the
   * 7.7 MB at 5 000 changed files. A row's menu context is `rowContext(id, viewItem)`, built by the page.
   */
  actions: Record<string, RowAction[]>;
  empty: EmptyText | null;
  label: string;
  /** REQ-TW-033: the view's filter in words (*Filtered: …*), drawn as a tinted strip above the rows; null unfiltered. */
  filtered: string | null;
  mode: PickMode;
  /** The host's selection, when the host changed it (a reveal, Search Branches); else the page keeps its own. */
  selected?: string[];
  focus?: string | null;
}

export type FromTreePage =
  | { type: 'ready' }
  | { type: 'select'; ids: string[]; focus: string | null }
  | { type: 'open'; id: string }
  | { type: 'expand'; id: string; open: boolean }
  | { type: 'action'; command: string; id: string }
  | { type: 'link'; command: string }
  | FromQuestion;

/** The messages every tree page sends, checked at the boundary (REQ-ARC-031): anything else is not one of them. */
export function isFromTreePage(value: unknown): value is FromTreePage {
  if (typeof value !== 'object' || value === null) return false;
  const message = value as Record<string, unknown>;
  const text = (key: string) => typeof message[key] === 'string';
  switch (message.type) {
    case 'ready': return true;
    case 'select': return Array.isArray(message.ids) && message.ids.every((id) => typeof id === 'string') && (message.focus === null || text('focus'));
    case 'open': return text('id');
    case 'expand': return text('id') && typeof message.open === 'boolean';
    case 'action': return text('id') && text('command');
    case 'link': return text('command');
    default: return isAnswer(value);
  }
}

/**
 * The chosen rows after a click, Space or Enter on `id` in `choose` or `single` mode. `add` is a
 * Ctrl+click or Ctrl+Space. A chosen row is unchosen; an unchosen one becomes the only one, or joins them with `add`
 * (never in `single`).
 */
export function choose(chosen: readonly string[], id: string, mode: Exclude<PickMode, 'select'>, add: boolean): string[] {
  if (chosen.includes(id)) return chosen.filter((each) => each !== id);
  return add && mode === 'choose' ? [...chosen, id] : [id];
}

/**
 * REQ-CMT-097: what a redraw keeps of the place the user was at. `before` is the rows' ids, `at` the new
 * rows' indices by id (the page builds it once a message, and reads it for what is still there), `first`…`last` the rows in view before (indices
 * into `before`). `shift` is how many rows the rows in view moved down
 * by: the first row in view that is still there and moved as the next such row did (a staged file leaves its place for
 * Staged, above, and must not be followed); scrolled by it, they stay where they were on screen. `focus` is the focused
 * row, or, when it is gone (a staged file's row is another row under Staged), the next row that is still there
 * (at the list's end, the one before). `anchor` is a row the user opened or closed: when it was in view and is still
 * there, it stays where it was on screen, and the rows around it follow it. `follow` is true when the focused row was in
 * view before and no such row holds the place: only then does the page scroll to keep the focus in view.
 */
export function keptPlace(before: readonly string[], at: ReadonlyMap<string, number>, first: number, last: number, focused: string | null, anchor: string | null = null): { shift: number; focus: string | null; follow: boolean } {
  const shifts: number[] = [];
  for (let index = Math.max(0, first); index <= Math.min(last, before.length - 1); index++) {
    const now = at.get(before[index]!);
    if (now !== undefined) shifts.push(now - index);
  }
  const held = anchor === null ? -1 : before.indexOf(anchor);
  // `held`: the anchor's index before the redraw; `anchored`: its index after, only when it was in view and is still there.
  const anchored = held >= first && held <= last ? at.get(anchor!) : undefined;
  const shift = anchored !== undefined ? anchored - held : shifts.find((each, index) => each === shifts[index + 1]) ?? shifts[0] ?? 0;
  const was = focused === null ? -1 : before.indexOf(focused);
  const follow = anchored === undefined && was >= first && was <= last;
  if (focused === null || at.has(focused)) return { shift, focus: focused, follow };
  const next = before.slice(was + 1).find((id) => at.has(id)) ?? before.slice(0, Math.max(was, 0)).reverse().find((id) => at.has(id));
  return { shift, focus: was < 0 ? null : next ?? null, follow };
}

/** What `rowArguments` asks of a page. */
export interface RowOwner { readonly viewId: string; owns(id: string): boolean; rowOf(context: unknown): unknown; rowsOf(context: unknown): unknown[] }

/**
 * A command's arguments from a Branches or Worktrees row: the page's menu hands over the row's context,
 * which becomes the row and the rows it acts on, as the tree handed its node and selection. Anything else passes
 * through as it came.
 */
export function rowArguments(pages: readonly RowOwner[], args: readonly unknown[]): unknown[] {
  const [first, ...rest] = args;
  const id = rowIdOf(first);
  if (id === null) return [...args];
  const owner = (first as { webview?: unknown }).webview;
  // VS Code names the webview the menu came from; another page's row (Changes) is that page's to read.
  const page = typeof owner === 'string' ? pages.find((each) => each.viewId === owner) : pages.find((each) => each.owns(id));
  return page ? [page.rowOf(first), page.rowsOf(first), ...rest.slice(1)] : [...args];
}

/** A row as a tree page has it: enough to find the rows above it (REQ-CMT-104, REQ-CMT-105). */
export interface RootedRow { kind?: string; level: number; pin?: boolean }

/** REQ-CMT-105: for each row, the index of the nearest pinnable row (`pin`) above it that holds it, or -1. One pass. */
export function pinParents(rows: readonly RootedRow[]): number[] {
  const open: number[] = [];
  return rows.map((row, index) => {
    while (open.length > 0 && rows[open[open.length - 1]!]!.level >= row.level) open.pop();
    const parent = open.length > 0 ? open[open.length - 1]! : -1;
    if (row.pin) open.push(index);
    return parent;
  });
}

/**
 * REQ-CMT-105: the row pinned at `depth` (0 the outermost) while row `index` is at the top: in the chain of its
 * pinnable ancestors and itself when pinnable; undefined past the chain's end.
 */
export function pinAt(rows: readonly RootedRow[], parents: readonly number[], index: number, depth: number): number | undefined {
  const first = rows[index]?.pin ? index : parents[index] ?? -1;
  let length = 0;
  for (let at = first; at >= 0; at = parents[at]!) length++;
  if (depth >= length) return undefined;
  let at = first;
  for (let step = length - 1; step > depth; step--) at = parents[at]!;
  return at;
}
