/**
 * REQ-DIF-106: Add Selection to Chat from the side-by-side view. Pure: which lines of the
 * working-tree file a selection stands for, and the arguments `workbench.action.chat.open` takes to attach them.
 */
import type { Chunk } from './align';

/**
 * What each column's text hands VS Code's own right-click menu (`data-vscode-context`); the
 * `webview/context` entry for Add Selection to Chat names it, with `gongjubao.chatAvailable`.
 */
export const SIDE_BY_SIDE_TEXT_CONTEXT = { webviewSection: 'sideBySideText' } as const;

/** Lines, 0-based, both ends included. */
export interface LineRange {
  readonly from: number;
  readonly to: number;
}

/** A selection in one of the two columns (0 left, 1 right), as lines. */
export interface PaneSelection extends LineRange {
  readonly pane: 0 | 1;
}

/**
 * The working-tree lines a selection stands for. In the working-tree column, the selection itself. In the other
 * column, each end moves over the unchanged lines by the blocks above it; an end inside a changed block takes that
 * block's whole extent on the working-tree side. Null when there is no working-tree column, or when every selected
 * line is one the working tree no longer has (a deleted block): the whole file is attached then.
 */
export function workingLines(chunks: readonly Chunk[], selection: PaneSelection, workingSide: 0 | 1 | null): LineRange | null {
  if (workingSide === null) return null;
  if (selection.pane === workingSide) return { from: selection.from, to: selection.to };
  const from = selection.pane === 0 ? 'a' : 'b';
  const to = from === 'a' ? 'b' : 'a';
  /** Where `line` lands: inside a block, that block's start or last line on the other side; else moved by the blocks above. */
  const map = (line: number, end: boolean): number => {
    let delta = 0;
    for (const block of chunks) {
      const [s0, s1] = block[from];
      const [t0, t1] = block[to];
      if (line < s0) break;
      if (line < s1) return end ? t1 - 1 : t0;
      delta = t1 - s1;
    }
    return line + delta;
  };
  const start = map(selection.from, false);
  const end = map(selection.to, true);
  return end < start ? null : { from: start, to: end };
}

/** VS Code's IRange: 1-based, a plain object (a `vscode.Range` loses the range in the chat command, measured). */
export interface ChatRange {
  readonly startLineNumber: number;
  readonly startColumn: number;
  readonly endLineNumber: number;
  readonly endColumn: number;
}

/** Whole lines `from`…`to`: from the first column of the first to past the last character of the last. */
export function chatRange(lines: LineRange, lineLength: (line: number) => number): ChatRange {
  return { startLineNumber: lines.from + 1, startColumn: 1, endLineNumber: lines.to + 1, endColumn: lineLength(lines.to) + 1 };
}

/** `workbench.action.chat.open`'s arguments: the file, with its lines when there are any. */
export function chatAttachArgs<Uri>(uri: Uri, range: ChatRange | null): { attachFiles: [{ uri: Uri; range?: ChatRange }] } {
  return { attachFiles: [range ? { uri, range } : { uri }] };
}
