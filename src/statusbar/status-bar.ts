import * as vscode from 'vscode';
import { branchWidget, operationWidget, type StatusBarItemModel } from '../core/statusbar/widgets';
import { localise } from '../l10n';
import { conflictedEntries } from '../core/repository/status';
import type { Repository, RepositoryManager } from '../repository/manager';

/**
 * The status-bar items (REQ-EDT-010, REQ-EDT-011, REQ-EDT-012).
 *
 * Two items, not one: the branch is routine and the in-progress indicator must not be
 * missable, so they carry different weight and different colours.
 */
export class StatusBar implements vscode.Disposable {
  private readonly branch: vscode.StatusBarItem;
  private readonly operation: vscode.StatusBarItem;
  private readonly subscriptions: vscode.Disposable[] = [];
  private lastFetch: number | null = null;

  constructor(private readonly repositories: RepositoryManager) {
    this.branch = vscode.window.createStatusBarItem('gongjubao.branch', vscode.StatusBarAlignment.Left, 100);
    this.operation = vscode.window.createStatusBarItem('gongjubao.operation', vscode.StatusBarAlignment.Left, 101);
    this.subscriptions.push(this.branch, this.operation);

    this.subscriptions.push(
      repositories.onDidChange(() => this.render()),
      // REQ-EDT-010: the active file's repository, so the widget follows the user.
      vscode.window.onDidChangeActiveTextEditor(() => this.render()),
    );
    this.render();
  }

  /** The repository the widget is describing: the active file's, or the only one. */
  private current(): Repository | undefined {
    const all = this.repositories.all;
    if (all.length === 0) return undefined;
    if (all.length === 1) return all[0];

    const active = vscode.window.activeTextEditor?.document.uri;
    if (active && active.scheme === 'file') {
      // REQ-GIT-031: ask `locate`, which is the one place that converts a `Uri` into the
      // workspace path space. Handing `PathResolver` an `fsPath` directly is a category
      // error: the active file in a nested repository resolved to
      // the outer one, and the status bar named the wrong branch for it.
      const match = this.repositories.locate(active)?.repository;
      if (match) return match;
    }
    return all[0];
  }

  private apply(item: vscode.StatusBarItem, model: StatusBarItemModel | null): void {
    if (!model) {
      item.hide();
      return;
    }
    item.text = localise(model.text);
    // One message per line; the newline is the adapter's, because it is not a language's.
    item.tooltip = model.tooltip.map(localise).join('\n');
    if (model.command !== undefined) item.command = model.command;
    item.backgroundColor = model.warning
      ? new vscode.ThemeColor('statusBarItem.warningBackground')
      : undefined;
    item.show();
  }

  render(): void {
    const repository = this.current();
    if (!repository) {
      this.branch.hide();
      this.operation.hide();
      return;
    }

    this.apply(
      this.branch,
      branchWidget({
        repository: repository.identity.label,
        state: repository.state,
        lastFetch: this.lastFetch,
      }),
    );

    this.apply(
      this.operation,
      operationWidget({
        repository: repository.identity.label,
        operation: repository.state.operation,
        conflicts: conflictedEntries(repository.state.status).length,
      }),
    );
  }

  /** Recorded so the branch tooltip can say "Last fetch: …" (REQ-EDT-011). */
  noteFetch(at = Date.now()): void {
    this.lastFetch = at;
    this.render();
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
  }
}
