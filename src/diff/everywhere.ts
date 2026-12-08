import * as vscode from 'vscode';
import { read } from '../settings';
import { nativeKey } from './content';

/**
 * REQ-DIF-090, REQ-DIF-091: every diff and every merge VS Code opens, in this extension's views.
 *
 * There is no API for choosing the editor another extension's `vscode.diff` — or VS Code's own
 * Source Control view — opens in, so this watches for the tab instead: a text diff someone else
 * opened is closed and its two documents shown side-by-side. The native editor can show for an
 * instant first; that is the platform's cost, stated in the requirement.
 *
 * A merge editor is recognised by its input's shape — `base`, `input1`, `input2` and `result`,
 * measured on 1.141. Its type is declared only in a proposed API, which REQ-ARC-011
 * keeps out of this source, but the object reaches the stable API all the same; IT-DIF-091 goes
 * red if that stops. Opening the merge editor dirties its result, so it is reverted as it is
 * closed — nothing it did is kept — and the file opens in this extension's merge view.
 *
 * Left alone: the diffs this extension opened natively on purpose (`diff.viewer: native`, a
 * binary file — `ownNative`), anything while `diff.viewer` is `native`, notebook diffs, and
 * tabs that were already open before the setting was turned on.
 */
export class Everywhere implements vscode.Disposable {
  private readonly subscription: vscode.Disposable;
  /** What each tab was last seen showing: a tab becoming active is not a new comparison. */
  private readonly seen = new WeakMap<vscode.Tab, string>();

  constructor(
    private readonly sideBySide: { showDocuments(left: vscode.Uri, right: vscode.Uri, title: string): Promise<boolean> },
    private readonly ownNative: Set<string>,
    private readonly openMerge: (file: vscode.Uri) => Thenable<unknown>,
  ) {
    this.subscription = vscode.window.tabGroups.onDidChangeTabs((event) => {
      for (const tab of [...event.opened, ...event.changed]) {
        const key = keyOf(tab.input);
        if (key === null || this.seen.get(tab) === key) continue;
        // A merge editor is taken over when it is the active editor (see `consider`), and it
        // can be reported open a moment before it becomes active.
        if (mergeResult(tab.input) && !tab.isActive) continue;
        this.seen.set(tab, key);
        void this.consider(tab, key);
      }
      // A native diff of ours is ours until it closes.
      for (const tab of event.closed) {
        const key = keyOf(tab.input);
        if (key !== null) this.ownNative.delete(key);
      }
    });
  }

  private async consider(tab: vscode.Tab, key: string): Promise<void> {
    // REQ-DIF-104 (3): a tab the user switched to VS Code's editor stays VS Code's.
    if (this.ownNative.has(key)) return;
    const input = tab.input;
    const merge = mergeResult(input);
    if (merge) {
      // Reverted and closed by the one command that does both without asking, which acts on
      // the active editor — a merge editor just opened is that.
      if (!read<boolean>('merge.everywhere') || !tab.isActive) return;
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      await this.openMerge(merge);
      return;
    }
    if (!(input instanceof vscode.TabInputTextDiff)) return;
    if (!read<boolean>('diff.everywhere') || read<string>('diff.viewer') === 'native') return;
    // Shown first, closed after: if the documents cannot be compared as text, the native
    // editor the user asked for stays where it is.
    if (await this.sideBySide.showDocuments(input.original, input.modified, tab.label)) await this.close(tab);
  }

  private async close(tab: vscode.Tab): Promise<void> {
    // Found again by its input, because a tab object from an event can be stale by the time
    // the comparison above has been read.
    for (const group of vscode.window.tabGroups.all) {
      const current = group.tabs.find((each) => each === tab || (each.input as unknown) === (tab.input as unknown));
      if (current) await vscode.window.tabGroups.close(current, true);
    }
  }

  dispose(): void {
    this.subscription.dispose();
  }
}

/** A diff's or a merge's identity, `null` for every other kind of tab. */
function keyOf(input: unknown): string | null {
  if (input instanceof vscode.TabInputTextDiff) return nativeKey(input.original, input.modified);
  const merge = mergeResult(input);
  return merge ? `merge|${merge.toString(true)}` : null;
}

/** The file a merge editor tab is merging into, or `null` for any other tab. */
export function mergeResult(input: unknown): vscode.Uri | null {
  if (typeof input !== 'object' || input === null) return null;
  const shape = input as Record<string, unknown>;
  const isUri = (value: unknown) => value instanceof vscode.Uri;
  return ['base', 'input1', 'input2', 'result'].every((key) => isUri(shape[key])) ? shape.result as vscode.Uri : null;
}
