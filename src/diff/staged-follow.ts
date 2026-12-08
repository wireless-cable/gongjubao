import * as vscode from 'vscode';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RepositoryManager } from '../repository/manager';

type Mode = 'two' | 'three';

/** What this needs of the two comparison views; `SideBySideDiff` and `ThreeWayView` both are one. */
interface FollowedView {
  onShow: ((staged: { root: string; path: string } | undefined) => void) | undefined;
  onClose: (() => void) | undefined;
  onVisible: (() => void) | undefined;
  placement: vscode.ViewColumn | undefined;
  readonly column: vscode.ViewColumn | undefined;
  /** Redraw only when what is shown changed. */
  refresh(onlyIfChanged: true): Promise<void>;
  close(): void;
}

/**
 * REQ-DIF-092: a staged file's comparison follows the file (the user's finding).
 *
 * Opened as asked; from then on HEAD ↔ Staged in two columns while the file matches what is
 * staged, HEAD | Staged | Local in three once an edit makes it differ, unsaved edits included,
 * and two again when they are gone. Either way it is redrawn as the file is typed into, saved,
 * staged or unstaged. The swap waits until
 * the comparison's tab is in view, and opens in its column without taking focus: no API opens a
 * webview behind another tab, so swapping one that is behind the editor would cover the editor.
 */
export class StagedFollow implements vscode.Disposable {
  private followed: { root: string; path: string; mode: Mode } | undefined;
  /** A swap found while the tab was behind another, done when it comes into view. */
  private waiting = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private checking: Promise<void> = Promise.resolve();
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly repositories: RepositoryManager,
    private readonly views: Record<Mode, { view: FollowedView; open(root: string, path: string): Thenable<unknown> }>,
  ) {
    for (const mode of ['two', 'three'] as const) {
      const { view } = views[mode];
      view.onShow = (staged) => {
        // Followed from here on, but not changed on opening: a comparison opens as asked
        // (REQ-CMT-022), and only an edit after that moves it to the other columns.
        this.waiting = false;
        if (staged) {
          this.followed = { ...staged, mode };
        } else if (this.followed?.mode === mode) {
          this.followed = undefined;
        }
      };
      view.onClose = () => { if (this.followed?.mode === mode) this.followed = undefined; };
      view.onVisible = () => { if (this.waiting) this.soon(0); };
    }
    this.subscriptions = [
      vscode.workspace.onDidChangeTextDocument((event) => {
        const followed = this.followed;
        if (followed && event.document.uri.scheme === 'file' && event.document.uri.fsPath === join(followed.root, followed.path)) this.soon();
      }),
      // Staging, unstaging, a save, a checkout. Every refresh cycle, not only one that changed the status
      // letters: staging more of a file already staged and changed again leaves them as they were.
      repositories.onDidRefresh((roots) => { if (this.followed && roots.includes(this.followed.root)) this.soon(); }),
    ];
  }

  /** Coalesced: a burst of keystrokes is one read of git. */
  private soon(delay = 250): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.checking = this.checking.then(() => this.check()).catch(() => undefined);
    }, delay);
  }

  /** For a test: resolves once every change seen so far has been acted on. */
  async settled(): Promise<void> {
    while (this.timer !== undefined) await new Promise((resolve) => setTimeout(resolve, 50));
    await this.checking;
  }

  private async check(): Promise<void> {
    const followed = this.followed;
    if (!followed) return;
    const want: Mode = await this.local(followed) === await this.staged(followed) ? 'two' : 'three';
    const current = this.views[followed.mode].view;
    if (want === followed.mode) {
      await current.refresh(true);
      return;
    }
    const column = current.column;
    this.waiting = column === undefined; // behind another tab: swapped when it comes into view
    if (this.waiting) return;
    const next = this.views[want];
    next.view.placement = column;
    await next.open(followed.root, followed.path);
    current.close();
  }

  /** The editor's text when the file is open, unsaved edits included; else the disk's. */
  private async local({ root, path }: { root: string; path: string }): Promise<string> {
    const file = join(root, path);
    const open = vscode.workspace.textDocuments.find((document) => document.uri.scheme === 'file' && document.uri.fsPath === file);
    const text = open ? open.getText() : await readFile(file, 'utf8').catch(() => '');
    return text.replace(/\r\n/g, '\n');
  }

  private async staged({ root, path }: { root: string; path: string }): Promise<string> {
    let text = '';
    const result = await this.repositories.git.run(['show', '--end-of-options', `:${path}`], { cwd: root, onStdout: (chunk) => (text += chunk) });
    return result.exitCode === 0 ? text.replace(/\r\n/g, '\n') : '';
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
