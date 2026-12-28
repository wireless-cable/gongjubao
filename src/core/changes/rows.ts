/**
 * The Changes view as rows for its webview (REQ-CMT-085).
 *
 * Pure: which rows are visible given what is open, each row's place for a screen reader (level, position,
 * set size), the three-state mark a group shows, the inline actions a row offers, and the context a row
 * hands VS Code's own webview context menu. The rows' words, commands and checkbox states stay the
 * tree's (`ChangesView.getTreeItem`), so the two cannot drift.
 */

import { filesIn, type TreeNode } from './tree';
import { MAX_FILTER } from './path-filter';
import { message, type Message } from '../l10n/message';
import { shownText } from '../l10n/shown';
import { isFromTreePage, type FromTreePage, type ToTreePage, type TreeRow } from '../tree-page';

// The tree page's own parts, shared with Branches and Worktrees.
export { visibleRows, rowContext, rowIdOf, type VisibleRow, type EmptyText } from '../tree-page';

/**
 * ✓ every change of the row is staged, – some are, empty none. No box draws it
 * (REQ-CMT-096): it is what Space does on the row and what `aria-checked` says.
 */
export type Mark = 'checked' | 'mixed' | 'unchecked';

/** REQ-CMT-096: a file staged and changed again: its band and mark, its hover *(partly staged)*. */
export function isPartlyStaged(node: TreeNode): boolean {
  return node.kind === 'file' && node.entry?.partial !== undefined;
}

/**
 * A group's mark from its files' marks: ✓ when every file is checked, empty when none is, – otherwise. A
 * file's own mark is given (`fileMark`), since where a partly staged file shows is still the caller's to say.
 */
export function groupMark(node: TreeNode, fileMark: (file: TreeNode) => Mark): Mark {
  if (node.kind === 'file') return fileMark(node);
  const marks = filesIn(node).map(fileMark);
  if (marks.length === 0) return 'unchecked';
  if (marks.every((mark) => mark === 'checked')) return 'checked';
  if (marks.every((mark) => mark === 'unchecked')) return 'unchecked';
  return 'mixed';
}

/**
 * The actions a row shows on hover and keyboard focus (REQ-CMT-081), in order, with their codicons. The
 * same clauses the tree's `view/item/context` inline entries had; a webview has no inline menu, so the
 * page draws them.
 */
export const INLINE_ACTIONS: readonly { command: string; icon: string; offered: (viewItem: string) => boolean }[] = [
  // REQ-CMT-098: go to the source, first as VS Code's Source Control puts Open File (`inline@1`); only on
  // a file row with a working-tree file: not a deleted one (`deleted` staged, `missing` not), not a delete/modify conflict.
  { command: 'gongjubao.showLocalVersion', icon: 'go-to-file', offered: (v) => /^file\.(?!deleted|missing)\w+(\.staged|\.partial)?$/.test(v) },
  // REQ-CMT-102: a root row offers what its section offers (`repository.unstaged`); above its sections, Rollback, Stash… and Stage (`repository.all`).
  { command: 'gongjubao.rollback', icon: 'revert', offered: (v) => /^(file\.(?!unversioned|ignored|conflicted)\w+(\.staged|\.partial)?$|(directory|section|repository)\.(unstaged|staged(\.partial)?)$|repository\.all$)/.test(v) },
  { command: 'gongjubao.deleteUntracked', icon: 'trash', offered: (v) => /^(file|directory|section|repository)\.unversioned$/.test(v) },
  { command: 'gongjubao.stashRow', icon: 'archive', offered: (v) => /^(file\.(?!unversioned|ignored|conflicted)\w+(\.partial)?|(directory|section|repository)\.unstaged|repository\.all)$/.test(v) },
  // REQ-CMT-099: a Staged folder or section with a partly staged file under it stages the rest (`.staged.partial`).
  { command: 'gongjubao.stage', icon: 'add', offered: (v) => /^(file\.(?!ignored|conflicted)\w+(\.partial)?|(directory|section|repository)\.(unstaged|unversioned|staged\.partial)|repository\.all)$/.test(v) },
  { command: 'gongjubao.unstage', icon: 'remove', offered: (v) => /^(file\.\w+\.(staged|partial)|(directory|section|repository)\.staged(\.partial)?)$/.test(v) },
  // REQ-CNF-034: a conflict row's actions. A content conflict merges or takes a side; a
  // delete/modify (`.deletion`) has no text to merge and keeps one of the two outcomes (REQ-CNF-002).
  { command: 'gongjubao.openMergeEditor', icon: 'git-merge', offered: (v) => v === 'file.conflicted' },
  { command: 'gongjubao.acceptYours', icon: 'all-left', offered: (v) => v === 'file.conflicted' },
  { command: 'gongjubao.acceptTheirs', icon: 'all-right', offered: (v) => v === 'file.conflicted' },
  { command: 'gongjubao.keepModified', icon: 'keep', offered: (v) => v === 'file.conflicted.deletion' },
  { command: 'gongjubao.keepDeleted', icon: 'trash', offered: (v) => v === 'file.conflicted.deletion' },
  // REQ-CNF-035: the operation header's Abort, always shown (`changes.css`).
  { command: 'gongjubao.abortOperation', icon: 'stop', offered: (v) => v === 'operation' },
];

/** The operation header's glyph by what is in progress, a codicon name the page draws too. */
export function operationIcon(rewrite: 'modify' | 'drop' | undefined): string {
  return rewrite === 'modify' ? 'edit' : rewrite === 'drop' ? 'trash' : 'git-merge';
}

/**
 * The row's actions in order. `incomingSide` is `merge.incomingSide`: the Accept icons point at the column their
 * side has in the merge view, so with theirs on the left they swap (DESIGN.md §11.8).
 */
export function inlineActionsFor(viewItem: string, incomingSide: 'left' | 'right' = 'right'): { command: string; icon: string }[] {
  const swap: Record<string, string> = incomingSide === 'left' ? { 'all-left': 'all-right', 'all-right': 'all-left' } : {};
  return INLINE_ACTIONS.filter((action) => action.offered(viewItem))
    .map(({ command, icon }) => ({ command, icon: command.startsWith('gongjubao.accept') ? swap[icon] ?? icon : icon }));
}

/** One Changes row as the page draws it: a tree page's row with the Changes view's own parts. */
export interface PageRow extends TreeRow {
  kind: TreeNode['kind'] | 'stash';
  /** null: Space does nothing on the row (a compared or an action row). */
  mark: Mark | null;
  /** REQ-CMT-096: a file staged and changed again: Staged's band in the modified colour, and a mark beside its letter. */
  partial: boolean;
  /** REQ-CMT-110: marked Always Take Incoming: a small sign, and its counterpart in the menu. */
  incoming: boolean;
  /** REQ-CMT-093: the file icon theme's definition for the row, drawn instead of `icon` when set. */
  themeIcon: string | null;
  /** The status letter at the row's right end, in its theme colour (REQ-CMT-081). */
  status: { badge: string; colour: string; label: string } | null;
  /** REQ-CMT-091: the row sits in Staged, on its shaded band. */
  staged: boolean;
  /** REQ-CMT-091: the thin line between Staged and what follows it is drawn above this row. */
  divider: boolean;
  /** REQ-CMT-102: a root row's repository colour slot (REQ-CMT-103), its *↓ ↑* and its count; null on other rows. */
  slot: number | null;
  /** REQ-CNF-035 in B: an operation header's or action row's repository name, before the label, in its colour. */
  prefix: string | null;
  tracking: string | null;
  count: number | null;
  /** REQ-CMT-105: the row stays at the top while its rows scroll (a root; in B, a section too). */
  pin: boolean;
  /** REQ-SHV-009: a stash's age, at the row's end. */
  age?: string;
  /** REQ-SHV-009: a stash file's marks before its status letter, *staged* or *unversioned*, with their theme colour. */
  tags?: { text: string; colour: string }[];
}

/** The words that the page's own script draws, from the host. */
export interface PageTexts {
  changes: string; stashes: string; tabs: string; bar: string; selected: string; applyFile: string; applyFiles: string;
  incoming: string; filter: string; filterHint: string; filterLabel: string; clear: string; clearHint: string;
}

/** REQ-SHV-009: the tabs of the Changes view. */
export type ChangesTab = 'changes' | 'stashes';

/** The tabs as the page draws them, with their counts; `open` is null while no repository is open, and no tab shows. */
export interface ToTabs { type: 'tabs'; open: ChangesTab | null; changes: number; stashes: number }

/**
 * REQ-CMT-097: whether `row` was drawn as the user asked of it: its box ticked in Unstaged or cleared in Staged, which
 * `ChangesView.asAsked` draws before git runs (+, −, Space, the box, the menu). Such a row leaving is the user's stage or
 * unstage, and the selection goes on to the next row; any other row leaving is a redraw nobody asked for.
 */
export function drawnAsAsked(row: Pick<PageRow, 'mark' | 'staged'>): boolean {
  return (row.mark === 'checked' && !row.staged) || (row.mark === 'unchecked' && row.staged);
}

/** What the page shows when there are no rows: the tree's welcome text and its links. */
export interface EmptyState { text: Message; links: { label: Message; command: string }[] }

/**
 * The tree's three `viewsWelcome` contents, which a webview view does not show (REQ-CMT-090, REQ-GIT-001): looking
 * while a scan runs with no repository yet, Initialize and Clone once it ended without one, else no changes. `unread`: a
 * repository whose status git did not give, and why. Nothing is known of its changes.
 */
export function emptyState(scanning: boolean, hasRepository: boolean, hiddenByFilter = 0, byPath = false, unread?: { label: string; why: string }): EmptyState {
  if (!hasRepository && scanning) return { text: message('Looking for Git repositories in this workspace…'), links: [] };
  if (!hasRepository) {
    return { text: message('No Git repository is open in this workspace.'), links: [
      { label: message('Initialize Repository…'), command: 'gongjubao.initRepository' },
      { label: message('Clone Repository…'), command: 'gongjubao.cloneRepository' },
    ] };
  }
  // REQ-CMT-106: the file filter hides the changes.
  if (hiddenByFilter > 0 && byPath) {
    return { text: message('No files match the filter. It hides {0} changed {0,choice,1#file|2#files}.', hiddenByFilter),
      links: [{ label: message('Clear Filter'), command: 'gongjubao.clearChangesFilter' }] };
  }
  // REQ-TW-033: Filter by Conflicted File hides the changes; the page says so, and offers them back.
  if (hiddenByFilter > 0) {
    return { text: hiddenByFilter === 1 ? message('No conflicted files. The filter hides 1 changed file.')
      : message('No conflicted files. The filter hides {0} changed files.', hiddenByFilter),
    links: [{ label: message('Show All Changes'), command: 'gongjubao.filterByConflicted' }] };
  }
  const text = unread ? message('The changes of {0} could not be read: {1}', shownText(unread.label), shownText(unread.why))
    : message('There are no changes: every file matches the last commit.');
  return { text, links: [
    { label: message('Show Git Panel'), command: 'gongjubao.showGitPanel' },
  ] };
}

/** REQ-CMT-093: a theme icon as the page draws it, an image as a data URI or a character of a theme font. */
export type PageIcon = { uri: string } | { char: string; font: string; color?: string; size?: string };

export interface ToPage extends ToTreePage<PageRow> {
  /** The definitions the rows name, and the theme's fonts as `@font-face` rules. */
  icons: Record<string, PageIcon>; fontFaces: string;
  /** The file filter, when the host changed it or the page is new: its text, null for no field. Else the page keeps its own. */
  filter?: string | null;
  /** The filter field takes the focus; sent until the page answers with its text. */
  focusFilter?: true;
}

/** What the page is sent of `ToPage`'s icons: those it has not had, the fonts when they changed. */
export interface IconsUpdate {
  icons: Record<string, PageIcon>;
  /** The page drops the definitions it holds before taking these: a new theme, or a reloaded page. */
  iconsReset?: true;
  fontFaces?: string;
}

/**
 * Each definition and the fonts are sent to the page once, not with every
 * draw (500 images and their fonts were megabytes a keystroke). `theme` is the loaded icon theme: another one,
 * and the page drops what it holds; `reset` after the page reloads.
 */
export class IconsSent {
  private sent = new Set<string>();
  private fontFaces: string | undefined;
  private theme: unknown;

  reset(): void {
    this.sent = new Set();
    this.fontFaces = undefined;
  }

  take(icons: Record<string, PageIcon>, fontFaces: string, theme: unknown): IconsUpdate {
    const fresh = this.fontFaces === undefined || theme !== this.theme;
    if (fresh) this.sent = new Set();
    this.theme = theme;
    // No prototype: a theme's id may be `__proto__`.
    const update: IconsUpdate = { icons: Object.create(null) as Record<string, PageIcon> };
    for (const [id, icon] of Object.entries(icons)) {
      if (this.sent.has(id)) continue;
      this.sent.add(id);
      update.icons[id] = icon;
    }
    if (fresh) update.iconsReset = true;
    if (fresh || fontFaces !== this.fontFaces) update.fontFaces = fontFaces;
    this.fontFaces = fontFaces;
    return update;
  }
}
export type FromPage = FromTreePage | { type: 'toggle'; id: string; checked: boolean } | { type: 'filter'; text: string | null } | { type: 'tab'; tab: ChangesTab };

/** The page's messages, checked at the boundary (REQ-ARC-031): anything else is dropped. */
export function isFromPage(value: unknown): value is FromPage {
  if (isFromTreePage(value)) return true;
  const message = value as Record<string, unknown> | null;
  if (message?.type === 'tab') return message.tab === 'changes' || message.tab === 'stashes';
  if (message?.type === 'filter') return message.text === null || (typeof message.text === 'string' && message.text.length <= MAX_FILTER);
  return typeof message === 'object' && message !== null && message.type === 'toggle' && typeof message.id === 'string' && typeof message.checked === 'boolean';
}

/**
 * REQ-CMT-091: which rows get the line above them: the first row after a Staged section at that section's level (the
 * top level in B; in A, in each repository).
 */
export function dividers(rows: readonly { level: number; staged: boolean }[]): boolean[] {
  // `last[level]`: whether the latest row at that level was staged, while no shallower row came after it. One pass.
  const last: boolean[] = [];
  return rows.map((row) => {
    const before = last[row.level];
    last.length = row.level + 1;
    last[row.level] = row.staged;
    return !row.staged && before === true;
  });
}
