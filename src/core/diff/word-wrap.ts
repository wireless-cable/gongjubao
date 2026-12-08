/**
 * Word wrap in the diff and merge tabs (REQ-DIF-107).
 *
 * The three tab kinds (the side-by-side diff, the three-pane compare, the merge view) wrap as the file's
 * `editor.wordWrap` and `editor.wordWrapColumn` say, read per file and language. Alt+Z is a session override
 * for the three together that never writes the setting: on, a tab wraps as its setting says or, where that is
 * `off`, at the view's width; off, no tab wraps.
 */

import { lineAtY, type ColumnGeometry } from './scroll-sync';

export type WrapMode = 'off' | 'on' | 'wordWrapColumn' | 'bounded';

/** How a tab wraps: `on` at the view's width, `wordWrapColumn` at `column` characters, `bounded` at the smaller. */
export interface Wrap {
  readonly mode: WrapMode;
  readonly column: number;
}

const MODES: readonly WrapMode[] = ['off', 'on', 'wordWrapColumn', 'bounded'];
/** VS Code's default `editor.wordWrapColumn`. */
const DEFAULT_COLUMN = 80;

/** A setting's values as read (anything at all), and the session's override (`undefined`: none). */
export function wrapOf(setting: unknown, column: unknown, override: boolean | undefined): Wrap {
  const mode = MODES.includes(setting as WrapMode) ? setting as WrapMode : 'off';
  const at = Number.isInteger(column) && (column as number) > 0 ? column as number : DEFAULT_COLUMN;
  if (override === undefined) return { mode, column: at };
  return { mode: override ? (mode === 'off' ? 'on' : mode) : 'off', column: at };
}

/** The page's check of what the host sent: a known mode and a whole column from 1 to 10000, or null. */
export function pageWrap(raw: unknown): Wrap | null {
  const { mode, column } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (!MODES.includes(mode as WrapMode) || !Number.isInteger(column) || (column as number) < 1 || (column as number) > 10_000) return null;
  return { mode: mode as WrapMode, column: column as number };
}

/** A page's state before the host has said: unwrapped. */
export const NO_WRAP: Wrap = { mode: 'off', column: DEFAULT_COLUMN };

/** Whether two wraps draw the same: the same mode, and the same column where the mode has one. */
export function sameWrap(a: Wrap, b: Wrap): boolean {
  return a.mode === b.mode && (a.mode === 'off' || a.mode === 'on' || a.column === b.column);
}

/** The (fractional) first and last line in a column's view, from the lines as drawn: a wrapped line is taller. */
export function linesInView(column: ColumnGeometry): { first: number; last: number } {
  return { first: lineAtY(column, column.scrollTop), last: lineAtY(column, column.scrollTop + column.clientHeight) };
}
