/**
 * The side-by-side two-column comparison's model (REQ-DIF-070…075).
 *
 * The same alignment and drawing rules as the three-pane view (`three-way-view`, REQ-DIF-051…
 * 055), for two versions — and the block actions the side-by-side view puts on its link column, as pure edits of
 * one side's lines. Whether a side may be edited is decided here too, so the page and the host
 * agree on it: a commit is history and never a target (REQ-DIF-073).
 */

import { lineChunks, type Chunk } from './align';
import { splitLines } from './three-way-view';
import { message, type Message } from '../l10n/message';
import type { Revision } from './revision';
import { HASH_LIKE } from '../git/object-id';
import type { SpaceText } from './stage-boxes';

/**
 * What a column holds, which decides what may change it. `document` is a version some other
 * part of VS Code compared (REQ-DIF-090): read-only, and never written through git.
 */
export type PaneRole = 'commit' | 'index' | 'working' | 'empty' | 'document';

interface TwoWayPane {
  /** The column heading: the path and a short identity — `src/a.ts @ 1a2b3c4`, `Staged`. */
  readonly title: string;
  /** The heading's tooltip: the full path and revision. */
  readonly detail: string;
  readonly text: string;
  readonly role: PaneRole;
}

export interface TwoWayData {
  readonly panes: readonly [TwoWayPane, TwoWayPane];
  /** The number of the texts the host sent, which the page's save names (`SideBySideDiff.save`). */
  readonly revision?: number;
  readonly chunks: readonly Chunk[];
  /** Set when a side is over the size bound and nothing was read: the page says so instead. */
  readonly tooLarge?: TooLarge;
  /** REQ-DIF-103: HEAD ↔ working tree from the Commit view, staged by checkbox. */
  readonly stage?: StageData;
  /** The right column's line (0-based) to open at, instead of the first change. */
  readonly line?: number;
  /** The unsaved text of the working column, of a tab that was closed and opens again (REQ-CNF-043). */
  readonly kept?: string;
  /** REQ-DIF-122: set on the staging view, either mode: its toolbar toggle. */
  readonly stageMode?: StageMode;
  /** REQ-DIF-129: what the page says when a changed line is too long to compare within itself, `{0}` its line; translated. */
  readonly longLine?: string;
}

/** REQ-DIF-122: the staging view's two modes, all changes since HEAD or only those not staged yet; texts translated. */
export interface StageMode {
  /** True: Staged ↔ Local, the changes not staged yet; false: HEAD ↔ Local with the boxes. */
  readonly unstaged: boolean;
  readonly text: { readonly aria: string; readonly only: string; readonly all: string; readonly save: string; readonly space: SpaceText };
}

const ARROW_MODIFIERS = ' · Shift: delete this block · Ctrl: copy above or below';

/**
 * A block arrow's tooltip (the column it copies from, `a` left or `b` right). Between the index and the working tree
 * it names what it does to git: into the working tree reverts to the staged text, into the index
 * stages the block.
 */
export function arrowTitle(roles: readonly [PaneRole, PaneRole], from: 'a' | 'b'): string {
  const into = roles[from === 'a' ? 1 : 0];
  const source = roles[from === 'a' ? 0 : 1];
  const text = source === 'index' && into === 'working' ? 'Revert to the staged text'
    : source === 'working' && into === 'index' ? 'Stage this block'
      : from === 'a' ? 'Replace the right block with this one' : 'Replace the left block with this one';
  return text + ARROW_MODIFIERS;
}

/** REQ-DIF-103: what the page needs to draw and write the boxes, and their texts, already translated. */
export interface StageData {
  /** The file's text in the index ('' when it has no entry). */
  readonly index: string;
  /** Whether HEAD has the file, and the working tree: an empty result then removes the index entry. */
  readonly headExists: boolean;
  readonly workExists: boolean;
  readonly text: StageText;
}

export interface StageText {
  /** The → button's name. */
  readonly revert: string;
  /** A block's box, `{0}`–`{1}` its working-tree lines (or HEAD's, for a deletion). */
  readonly block: string;
  /** A line's box; `{0}` the line number. */
  readonly line: string;
  /** A deleted line's box; `{0}` HEAD's line number. */
  readonly deleted: string;
  /** The hover text of a block staged and then edited again. */
  readonly differently: string;
  /** The badge's tooltip while a box is changed and not yet written. */
  readonly pending: string;
  /** The badge itself, short so that it never wraps a toolbar button. */
  readonly notYet: string;
  /** Shown instead while a checked block has unsaved edits, which are not staged. */
  readonly save: string;
}

/** What the page shows in place of a comparison that was too large to read, already translated. */
interface TooLarge {
  readonly message: string;
  /** The label of the button that reads both sides anyway. */
  readonly button: string;
  /** While it loads them: the button's reason (no full stop) and the wait indicator's label. */
  readonly loading: string;
  readonly waiting: string;
  /** The notice's text once a load has failed; the button tries again. */
  readonly failed: string;
}

/**
 * Whether a comparison is over VS Code's own
 * `diffEditor.maxFileSize`, from sizes known *before* either side is read.
 *
 * The setting is in megabytes and 0 means no limit, as VS Code reads it. A size that could not be
 * found is `null` and never trips the bound — not knowing is not a reason to refuse.
 */
export function overLimit(sizes: readonly (number | null)[], limitMb: number): boolean {
  if (!(limitMb > 0)) return false;
  return sizes.some((size) => size !== null && size > limitMb * 1024 * 1024);
}

/**
 * REQ-DIF-074: a column's heading — the path and the short identity, `Staged` or `Local`.
 * (The tab title, `diffTitle`, says the same.)
 */
export function paneHeading(path: string, revision: Revision): string {
  if (revision.kind !== 'commit') return `${path} — ${revision.kind === 'index' ? 'Staged' : 'Local'}`;
  return `${path} @ ${HASH_LIKE.test(revision.rev) ? revision.rev.slice(0, 7) : revision.rev}`;
}

export function twoWayData(left: TwoWayPane, right: TwoWayPane): TwoWayData {
  return { panes: [left, right], chunks: lineChunks(splitLines(left.text), splitLines(right.text)) };
}

/** REQ-DIF-072/073: the working tree is typed into and saved; the index changes through git. */
export function isEditable(role: PaneRole): boolean {
  return role === 'working' || role === 'index';
}

/**
 * the side-by-side view's actions on a block, from the side its arrow is on (REQ-DIF-073).
 *
 * - `replace` (click, Alt+Left/Right): the other side's block becomes this one.
 * - `delete` (Shift+click): this block is removed from this side.
 * - `copyUp` / `copyDown` (Ctrl+click): this block is inserted above or below the other side's
 *   block, which stays.
 */
export type BlockAction = 'replace' | 'delete' | 'copyUp' | 'copyDown';

/** Which side an action changes: `delete` changes its own, the rest change the other. */
export function actionTarget(action: BlockAction, from: 'a' | 'b'): 'a' | 'b' {
  return action === 'delete' ? from : from === 'a' ? 'b' : 'a';
}

/** Whether the action may be offered: its target must be a side that can change. */
export function canApply(data: TwoWayData, action: BlockAction, from: 'a' | 'b'): boolean {
  const target = actionTarget(action, from);
  return isEditable(data.panes[target === 'a' ? 0 : 1].role);
}

/** The target side's lines after `action` on `chunk`, taken from the side `from`. */
export function applyBlock(
  lines: { readonly a: readonly string[]; readonly b: readonly string[] },
  chunk: Chunk,
  from: 'a' | 'b',
  action: BlockAction,
): string[] {
  const other = from === 'a' ? 'b' : 'a';
  const [start, end] = chunk[from];
  const block = lines[from].slice(start, end);
  if (action === 'delete') return [...lines[from].slice(0, start), ...lines[from].slice(end)];
  const [targetStart, targetEnd] = chunk[other];
  const target = lines[other];
  if (action === 'replace') return [...target.slice(0, targetStart), ...block, ...target.slice(targetEnd)];
  const at = action === 'copyUp' ? targetStart : targetEnd;
  return [...target.slice(0, at), ...block, ...target.slice(at)];
}

/**
 * Lines back into text the way the original was written: its line ending, and a final newline
 * only if it had one — so an action that touches one block changes nothing else in the file.
 */
export function joinLines(lines: readonly string[], like: string): string {
  if (lines.length === 0) return '';
  const eol = like.includes('\r\n') ? '\r\n' : '\n';
  const final = like === '' || /\r?\n$/.test(like) ? eol : '';
  return lines.join(eol) + final;
}

/**
 * REQ-DIF-070: a comparison that cannot be shown as text goes to VS Code's own diff, and says why.
 * A NUL in the first 8 000 bytes is git's own test for binary.
 */
export function textProblem(texts: readonly string[]): Message | null {
  return texts.some((text) => text.slice(0, 8000).includes('\0'))
    ? message('A binary file is compared in VS Code\'s own diff editor.')
    : null;
}
