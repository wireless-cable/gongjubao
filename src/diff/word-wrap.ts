import * as vscode from 'vscode';
import { wrapOf, type Wrap } from '../core/diff/word-wrap';

/** One of the three tab kinds REQ-DIF-107 wraps: whether it is the active tab, its file, and its page. */
export interface WrapTab {
  readonly wrapActive: boolean;
  /** The file it shows, as a document where it can be had (its language picks `[lang]` settings); none while closed. */
  wrapScope(): Promise<vscode.ConfigurationScope | undefined>;
  postWrap(wrap: Wrap): void;
}

/**
 * REQ-DIF-107: the word wrap of the diff and merge tabs. Each tab wraps as its
 * file's `editor.wordWrap` and `editor.wordWrapColumn` say; Alt+Z sets an override for all three kinds together,
 * kept for this session only and never written to the settings. A change to either setting drops it.
 */
export class WordWrap implements vscode.Disposable {
  private override: boolean | undefined;
  private readonly listener: vscode.Disposable;

  constructor(private readonly tabs: readonly WrapTab[]) {
    this.listener = vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('editor.wordWrap') && !event.affectsConfiguration('editor.wordWrapColumn')) return;
      this.override = undefined;
      void this.broadcast();
    });
  }

  /** What `tab` wraps as now, or undefined while it shows nothing. */
  async of(tab: WrapTab): Promise<Wrap | undefined> {
    const scope = await tab.wrapScope();
    if (!scope) return undefined;
    const editor = vscode.workspace.getConfiguration('editor', scope);
    return wrapOf(editor.get('wordWrap'), editor.get('wordWrapColumn'), this.override);
  }

  /** Tell `tab`'s page how to wrap: when it has loaded, and after every change. */
  async send(tab: WrapTab): Promise<void> {
    const wrap = await this.of(tab);
    if (wrap) tab.postWrap(wrap);
  }

  /** Alt+Z in one of the tabs: the opposite of what the active one shows, for every tab, open or behind. */
  async toggle(): Promise<void> {
    const active = this.tabs.find((tab) => tab.wrapActive);
    const now = active ? await this.of(active) : undefined;
    if (!now) return;
    this.override = now.mode === 'off';
    await this.broadcast();
  }

  private async broadcast(): Promise<void> {
    await Promise.all(this.tabs.map((tab) => this.send(tab)));
  }

  dispose(): void {
    this.listener.dispose();
  }
}
