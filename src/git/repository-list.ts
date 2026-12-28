import * as vscode from 'vscode';
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { safeWindow } from '../notify/messages';
import { refuseWhenUntrusted } from './operations';
import type { GitExecutor } from './executor';
import { followsLink } from './working-tree';
import { nodeFileSystem, textToChange } from '../repository/filesystem';
import type { Repository, RepositoryManager } from '../repository/manager';

/**
 * A list the extension keeps for a repository, one line per entry, in its common git directory's `info/` (where
 * git keeps `info/exclude` too, so a linked worktree shares its main repository's list). `file` is its path there.
 */
export function listFileOf(repository: Repository, file: string): string {
  return `${repository.commonDir}/${file}`;
}

/** Larger than any list made by hand or by the menu. */
const MAX_LIST = 64 * 1024;

/**
 * The list's text, read on every use: it is a few lines, and the user may edit it by hand. '' when there is none, and
 * for what is not a list: a link, a pipe or a folder in its place, or more than `MAX_LIST`.
 */
export function readList(repository: Repository, file: string): string {
  const path = listFileOf(repository, file);
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > MAX_LIST || followsLink(repository.commonDir, path)) return '';
    return nodeFileSystem.readFile(path) ?? '';
  } catch {
    // No list yet is the ordinary case.
    return '';
  }
}

/**
 * False when the list is not written, and the user is told: never in a repository that is not trusted, where `action` is refused
 * (REQ-ARC-041), never through a link out of the git directory (`refusal`), and never over what cannot be read.
 */
export function editList(repository: Repository, file: string, action: string, change: (text: string) => string, refusal: (path: string) => string, git: Pick<GitExecutor, 'trusts'>): boolean {
  if (refuseWhenUntrusted(action, undefined, { git, root: repository.root })) return false;
  const path = listFileOf(repository, file);
  if (followsLink(repository.commonDir, path)) {
    void safeWindow.showWarningMessage(refusal(path));
    return false;
  }
  const text = textToChange(path);
  if (text === null) {
    void safeWindow.showWarningMessage(vscode.l10n.t('Could not read {0}, so nothing was written.', path));
    return false;
  }
  mkdirSync(`${repository.commonDir}/info`, { recursive: true });
  writeFileSync(path, change(text));
  return true;
}

/** Tells when a repository's list changes, also by an edit outside VS Code. */
export class ListWatch {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  /** The list file of each repository's common git directory. */
  private readonly watchers = new Map<string, vscode.FileSystemWatcher>();
  private readonly listening: vscode.Disposable;

  constructor(private readonly repositories: RepositoryManager, private readonly file: string) {
    this.watch();
    this.listening = repositories.onDidChange(() => this.watch());
  }

  fire(): void {
    this.changed.fire();
  }

  private watch(): void {
    const dirs = new Set(this.repositories.all.map((repository) => repository.commonDir));
    for (const [dir, watcher] of this.watchers) {
      if (!dirs.has(dir)) { watcher.dispose(); this.watchers.delete(dir); }
    }
    for (const dir of dirs) {
      if (this.watchers.has(dir)) continue;
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), this.file));
      const fire = () => this.changed.fire();
      watcher.onDidCreate(fire);
      watcher.onDidChange(fire);
      watcher.onDidDelete(fire);
      this.watchers.set(dir, watcher);
    }
  }

  dispose(): void {
    this.listening.dispose();
    for (const watcher of this.watchers.values()) watcher.dispose();
    this.changed.dispose();
  }
}
