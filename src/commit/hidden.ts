import * as vscode from 'vscode';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';
import { editList, ListWatch, listFileOf, readList } from '../git/repository-list';
import { fitsOnLine, printable } from '../core/git/delimited';
import { message } from '../core/l10n/message';
import { HIDDEN_FILE, parseHidden, isHidden, withHidden, withoutHidden } from '../core/changes/hidden';
import type { GitExecutor } from '../git/executor';
import type { Repository, RepositoryManager } from '../repository/manager';

/** REQ-CMT-082: the hidden list of a repository (`src/git/repository-list.ts` says where it is kept). */
export function hiddenOf(repository: Repository): string[] {
  return parseHidden(readList(repository, HIDDEN_FILE));
}

/** The repository's changes (not ignored) that the list hides, by repository path. */
export function hiddenChangesOf(repository: Repository): string[] {
  const hidden = hiddenOf(repository);
  if (hidden.length === 0) return [];
  return repository.state.status.entries
    .filter((entry) => entry.unstaged !== 'ignored' && isHidden(entry.path, hidden))
    .map((entry) => entry.path);
}

/** False, with the reason shown, when the list is not written. */
function edit(git: GitExecutor, repository: Repository, action: string, change: (text: string) => string): boolean {
  return editList(repository, HIDDEN_FILE, action, change, (path) =>
    vscode.l10n.t('The hidden list was not changed: {0} is a symbolic link or lies behind one, and the list would be written into the file it points at.', path), git);
}

/** Hide from Changes and the Hidden Changes pick. */
export class HiddenChanges {
  private readonly list: ListWatch;
  readonly onDidChange: vscode.Event<void>;

  constructor(private readonly repositories: RepositoryManager) {
    this.list = new ListWatch(repositories, HIDDEN_FILE);
    this.onDidChange = this.list.onDidChange;
  }

  /** `paths` are repository paths, a folder's ending in `/`. */
  hide(repository: Repository, paths: readonly string[]): void {
    const unnamed = paths.filter((path) => !fitsOnLine(path));
    if (unnamed.length > 0) void safeWindow.showWarningMessage(vscode.l10n.t('Not hidden: {0}. A name with a line break cannot be in the list.', unnamed.map(printable).join(', ')));
    if (unnamed.length === paths.length) return;
    if (edit(this.repositories.git, repository, 'Hide from Changes', (text) => paths.reduce(withHidden, text))) this.list.fire();
  }

  unhide(repository: Repository, path: string): void {
    if (edit(this.repositories.git, repository, 'Unhide', (text) => withoutHidden(text, path))) this.list.fire();
  }

  /** The quick pick: each path with how many changes it hides now, Unhide on each. */
  async show(): Promise<void> {
    const withList = this.repositories.all.filter((repository) => hiddenOf(repository).length > 0);
    let repository = withList[0];
    if (withList.length > 1) {
      const chosen = await vscode.window.showQuickPick(
        withList.map((each) => ({ label: each.identity.label, repository: each })),
        { title: vscode.l10n.t('Hidden Changes'), placeHolder: vscode.l10n.t('Select a repository') });
      repository = chosen?.repository;
    }
    if (!repository) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Nothing is hidden from Changes.'));
      return;
    }
    const target = repository;
    const unhide = { iconPath: new vscode.ThemeIcon('eye'), tooltip: vscode.l10n.t('Unhide') };
    const openList = { iconPath: new vscode.ThemeIcon('go-to-file'), tooltip: vscode.l10n.t('Open the List File') };
    const pick = vscode.window.createQuickPick<vscode.QuickPickItem>();
    pick.title = vscode.l10n.t('Hidden Changes — {0}', target.identity.label);
    pick.placeholder = vscode.l10n.t('Select a path to unhide it');
    pick.buttons = [openList];
    const fill = () => {
      const changes = target.state.status.entries.filter((entry) => entry.unstaged !== 'ignored').map((entry) => entry.path);
      pick.items = hiddenOf(target).map((path) => {
        const count = changes.filter((each) => isHidden(each, [path])).length;
        return {
          label: path,
          description: count === 0 ? vscode.l10n.t('no changes now') : localise(message('{0} {0,choice,1#change|2#changes}', count)),
          buttons: [unhide],
        };
      });
      if (pick.items.length === 0) pick.hide();
    };
    fill();
    const done = new Promise<void>((resolve) => pick.onDidHide(() => resolve()));
    pick.onDidTriggerItemButton((event) => { this.unhide(target, event.item.label); fill(); });
    pick.onDidAccept(() => {
      const item = pick.selectedItems[0];
      if (item) this.unhide(target, item.label);
      fill();
    });
    pick.onDidTriggerButton(() => {
      pick.hide();
      void vscode.window.showTextDocument(vscode.Uri.file(listFileOf(target, HIDDEN_FILE)));
    });
    pick.show();
    await done;
    pick.dispose();
  }

  dispose(): void {
    this.list.dispose();
  }
}
