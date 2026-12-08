import * as vscode from 'vscode';
import { dirname } from 'node:path';
import { commentTokens, editorKeymap, type CommentTokens } from '../core/commands/keys';
import type { KeyLabels } from '../keys';
import type { WrapTab } from './word-wrap';

/** One of the three tab kinds: its file (for the comment tokens) as REQ-DIF-107 already asks, and its page. */
export interface KeysTab extends Pick<WrapTab, 'wrapScope'> {
  postKeys(keys: Record<string, string>, comment: CommentTokens | undefined): void;
}

/**
 * REQ-DIF-113: the editing keys of the diff and merge columns are the ones the user's
 * Keyboard Shortcuts hold for VS Code's own editor commands, sent to each page when it loads and again whenever
 * the user's `keybindings.json` changes or an extension comes or goes (VS Code's defaults carry every extension's).
 */
export class EditorKeys implements vscode.Disposable {
  private readonly listeners: vscode.Disposable[];

  constructor(private readonly labels: KeyLabels, private readonly tabs: readonly KeysTab[]) {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dirname(labels.userFile())), 'keybindings.json'));
    const changed = () => void this.broadcast();
    this.listeners = [watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed), vscode.extensions.onDidChange(changed)];
  }

  /** Tell `tab`'s page its keys: when it has loaded, and after every change. */
  async send(tab: KeysTab): Promise<void> {
    const scope = await tab.wrapScope();
    if (!scope) return;
    const language = 'languageId' in scope ? (scope as vscode.TextDocument).languageId : undefined;
    tab.postKeys(editorKeymap(await this.labels.defaults(), this.labels.user(), this.labels.ours), commentTokens(language));
  }

  private async broadcast(): Promise<void> {
    await Promise.all(this.tabs.map((tab) => this.send(tab)));
  }

  dispose(): void {
    for (const listener of this.listeners) listener.dispose();
  }
}
