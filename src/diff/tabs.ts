import * as vscode from 'vscode';

/** The two sides of one comparison a tab shows. */
export interface DiffPair { readonly original: vscode.Uri; readonly modified: vscode.Uri }

/**
 * Every comparison a tab input holds: a diff tab's one pair, or **each row of the multi-file
 * review window** (REQ-DIF-042), and none for any other tab.
 *
 * The review window is a `TabInputTextMultiDiff`, read by shape rather than by `instanceof`: the
 * class is not in the pinned `@types/vscode`, this project's floor being older than the release
 * that added it. Measured in a running host, its only key is `textDiffs`.
 */
function diffPairs(input: unknown): readonly DiffPair[] {
  if (input instanceof vscode.TabInputTextDiff) return [input];
  const rows = (input as { textDiffs?: readonly DiffPair[] } | undefined)?.textDiffs;
  return Array.isArray(rows) ? rows : [];
}

/** Whether one side of the pair is this document. */
function pairShows(pair: DiffPair, uri: vscode.Uri): boolean {
  const key = uri.toString();
  return pair.original.toString() === key || pair.modified.toString() === key;
}

/**
 * The comparisons showing this document, in every tab of every group, or with `inFront` only in
 * the tab in front of each group (what is on screen).
 */
export function diffTabsShowing(uri: vscode.Uri, inFront = false): DiffPair[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => (inFront ? (group.activeTab ? [group.activeTab] : []) : group.tabs))
    .flatMap((tab) => diffPairs(tab.input))
    .filter((pair) => pairShows(pair, uri));
}

/**
 * The `original`/`modified` pair the caret is reading — a plain diff tab, **or one row of the
 * multi-file review window**.
 *
 * Reading only `TabInputTextDiff` meant the review window had no sides at all:
 * `gongjubao.hunkAction` stayed `none` so the menu offered both directions, and Apply/Revert
 * answered *"Open a diff and put the cursor in the change you want to apply"* inside the very
 * window REQ-DIF-043 is about. `IT-DIF-043` did not see it because it opens a plain `vscode.diff`
 * rather than the review window. In the review window `activeTextEditor` is the focused row's own
 * side, so the caret is what picks the row: the tab holds every file in the window and nothing
 * else says which one is being read.
 */
export function diffPairOf(input: unknown): DiffPair | undefined {
  if (input instanceof vscode.TabInputTextDiff) return input;
  const caret = vscode.window.activeTextEditor?.document.uri;
  return caret ? diffPairs(input).find((pair) => pairShows(pair, caret)) : undefined;
}
