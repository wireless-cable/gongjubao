import * as vscode from 'vscode';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';
import { refuseWhenUntrusted } from '../git/operations';
import { followsLink } from '../git/working-tree';
import { message } from '../core/l10n/message';
import { HIDDEN_FILE, parseHidden, isHidden, withHidden, withoutHidden } from '../core/changes/hidden';
import type { Repository, RepositoryManager } from '../repository/manager';

/**
 * REQ-CMT-082: the hidden list of a repository, in its common git directory's `info/` (where git
 * keeps `info/exclude` too, so a linked worktree shares its main repository's list). Read on
 * every use: the file is a few lines, and the user may edit it by hand.
 */
export function hiddenFileOf(repository: Repository): string {
  return `${repository.commonDir}/${HIDDEN_FILE}`;
}

export function hiddenOf(repository: Repository): string[] {
  try {
    return parseHidden(readFileSync(hiddenFileOf(repository), 'utf8'));
  } catch {
    // No list yet is the ordinary case.
    return [];
  }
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
function edit(repository: Repository, change: (text: string) => string): boolean {
  const file = hiddenFileOf(repository);
  // never through a link out of the git directory.
  if (followsLink(repository.commonDir, file)) {
    void safeWindow.showWarningMessage(vscode.l10n.t('The hidden list was not changed: {0} is a symbolic link or lies behind one, and the list would be written into the file it points at.', file));
    return false;
  }
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    mkdirSync(`${repository.commonDir}/info`, { recursive: true });
  }
  writeFileSync(file, change(text));
  return true;
}

/** Hide from Changes and the Hidden Changes pick. */
export class HiddenChanges {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  /** The list file of each repository's common git directory, watched (an edit outside VS Code too). */
  private readonly watchers = new Map<string, vscode.FileSystemWatcher>();
  private readonly listening: vscode.Disposable;

  constructor(private readonly repositories: RepositoryManager) {
    this.watch();
    this.listening = repositories.onDidChange(() => this.watch());
  }

  private watch(): void {
    const dirs = new Set(this.repositories.all.map((repository) => repository.commonDir));
    for (const [dir, watcher] of this.watchers) {
      if (!dirs.has(dir)) { watcher.dispose(); this.watchers.delete(dir); }
    }
    for (const dir of dirs) {
      if (this.watchers.has(dir)) continue;
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), HIDDEN_FILE));
      const fire = () => this.changed.fire();
      watcher.onDidCreate(fire);
      watcher.onDidChange(fire);
      watcher.onDidDelete(fire);
      this.watchers.set(dir, watcher);
    }
  }

  /** `paths` are repository paths, a folder's ending in `/`. */
  hide(repository: Repository, paths: readonly string[]): void {
    // Writes under .git/ without git (REQ-ARC-041).
    if (refuseWhenUntrusted('Hide from Changes')) return;
    if (edit(repository, (text) => paths.reduce(withHidden, text))) this.changed.fire();
  }

  unhide(repository: Repository, path: string): void {
    if (refuseWhenUntrusted('Unhide')) return;
    if (edit(repository, (text) => withoutHidden(text, path))) this.changed.fire();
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
      void vscode.window.showTextDocument(vscode.Uri.file(hiddenFileOf(target)));
    });
    pick.show();
    await done;
    pick.dispose();
  }

  dispose(): void {
    this.listening.dispose();
    for (const watcher of this.watchers.values()) watcher.dispose();
    this.changed.dispose();
  }
}
