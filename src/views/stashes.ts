import { statSync } from 'node:fs';
import { posix } from 'node:path';
import * as vscode from 'vscode';
import { decorate } from '../core/changes/decoration';
import { rootBranch, rootIcon } from '../core/changes/roots';
import { orderByLabel } from '../core/workspace/scope';
import {
  stashAge, stashFilesArgs, stashFilesFrom, stashParentsArgs, stashStagedArgs, stashUntrackedArgs, type StashContent, type StashFile,
} from '../core/stash/files';
import { parseStashList, stashListArgs, type StashEntry } from '../core/stash/stash';
import { gitReason } from '../core/git/delimited';
import { localise } from '../l10n';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { ChangesView } from './changes';
import type { TreeSource } from './tree-page';

/** A row of the Stashes tab: a repository (with several open), a stash, or a file of it. */
export type StashNode =
  | { readonly kind: 'root'; readonly id: string; readonly repository: Repository }
  | { readonly kind: 'stash'; readonly id: string; readonly repository: Repository; readonly entry: StashEntry }
  | { readonly kind: 'file'; readonly id: string; readonly repository: Repository; readonly entry: StashEntry; readonly content: StashContent; readonly file: StashFile }
  /** Under a stash whose files git could not read: why. */
  | { readonly kind: 'unread'; readonly id: string; readonly reason: string };

export type StashFileNode = Extract<StashNode, { kind: 'file' }>;
type StashRow = Extract<StashNode, { kind: 'stash' }>;

/**
 * The stash list changes with its reflog, and with reftable with that store's table list, so a list is read again only
 * when that file changed. No file: no stash was ever made (null), and git is not asked.
 */
function stamp(commonDir: string): string | null {
  for (const file of ['reftable/tables.list', 'logs/refs/stash']) {
    try {
      const { mtimeMs, size, ino } = statSync(`${commonDir}/${file}`);
      return `${mtimeMs}:${size}:${ino}`;
    } catch { /* Not there: the next one. */ }
  }
  return null;
}

/**
 * The Stashes tab of the Changes view (REQ-SHV-009), as a tree source: the stashes of each repository in scope, newest
 * first. The files of a stash are read when its row is opened, and their rows are kept, as a stash never changes. The event
 * is fired only when what the rows show changed, not for each refresh of a repository.
 */
export class StashesView implements TreeSource<StashNode>, vscode.Disposable {
  private readonly lists = new Map<string, { stamp: string | null; entries: readonly StashEntry[] }>();
  /** The rows under a stash, by the id of its row: none yet while its files are read. */
  private readonly opened = new Map<string, readonly StashNode[]>();
  /** What the rows showed when the event was fired last. */
  private shown = '';
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly repositories: RepositoryManager, private readonly changes: Pick<ChangesView, 'shownRepositories' | 'scopedTo' | 'rootState'>) {
    const refresh = () => void this.refresh();
    this.subscriptions = [repositories.onDidRefresh(refresh), repositories.onDidChange(refresh), repositories.onDidChangeRefs(refresh)];
    refresh();
  }

  /** Reads the lists that changed. A slower read never replaces a newer one: each is stamped before git runs. */
  async refresh(): Promise<void> {
    const roots = new Set(this.repositories.all.map((repository) => repository.root));
    for (const root of this.lists.keys()) if (!roots.has(root)) this.lists.delete(root);
    await Promise.all(this.repositories.all.map(async (repository) => {
      const now = stamp(repository.commonDir);
      const known = this.lists.get(repository.root);
      if (known && known.stamp === now) return;
      const next = { stamp: now, entries: known?.entries ?? [] };
      this.lists.set(repository.root, next);
      const listed = now === null ? '' : await this.repositories.git.textOrNull(stashListArgs(), { cwd: repository.root });
      if (this.lists.get(repository.root) !== next) return;
      // git did not answer: what was listed stays, and the next refresh asks again.
      if (listed === null) next.stamp = 'unread';
      else next.entries = parseStashList(listed);
    }));
    const kept = new Set(this.repositories.all.flatMap((repository) => this.stashesOf(repository)).map((node) => node.id));
    for (const id of this.opened.keys()) if (!kept.has(id)) this.opened.delete(id);
    const shown = JSON.stringify([this.changes.scopedTo, this.repositories.all.length, this.changes.shownRepositories.map((repository) => {
      const entries = this.entriesOf(repository);
      const state = this.changes.rootState(repository);
      return [repository.root, repository.identity, rootBranch(state), rootIcon(state), entries, entries.map((entry) => this.age(entry))];
    })]);
    if (shown === this.shown) return;
    this.shown = shown;
    this.changed.fire();
  }

  private entriesOf(repository: Repository): readonly StashEntry[] {
    return this.lists.get(repository.root)?.entries ?? [];
  }

  /** The stashes in scope; those that two worktrees of a repository share count once. */
  get count(): number {
    return new Set(this.changes.shownRepositories.flatMap((repository) => this.entriesOf(repository).map((entry) => entry.sha))).size;
  }

  filtered(): string | null {
    const scoped = this.changes.scopedTo;
    return scoped === null ? null : vscode.l10n.t('Filtered: {0}', scoped);
  }

  getChildren(element?: StashNode): StashNode[] {
    if (!element) {
      const shown = orderByLabel(this.changes.shownRepositories, (repository) => repository.identity.label);
      return this.repositories.all.length > 1
        ? shown.filter((repository) => this.entriesOf(repository).length > 0).map((repository) => ({ kind: 'root', id: `stashes:${repository.root}`, repository }))
        : shown.flatMap((repository) => this.stashesOf(repository));
    }
    if (element.kind === 'root') return this.stashesOf(element.repository);
    if (element.kind !== 'stash') return [];
    const opened = this.opened.get(element.id);
    if (!opened) void this.read(element);
    return [...(opened ?? [])];
  }

  private stashesOf(repository: Repository): StashRow[] {
    return this.entriesOf(repository).map((entry) => ({ kind: 'stash', id: `stash:${repository.root}:${entry.sha}`, repository, entry }));
  }

  private async read({ id, repository, entry }: StashRow): Promise<void> {
    this.opened.set(id, []);
    const text = async (args: string[]): Promise<string> => {
      let out = '';
      const result = await this.repositories.git.run(args, { cwd: repository.root, probe: true, onStdout: (chunk) => (out += chunk) });
      if (result.exitCode !== 0) throw new Error(gitReason(result));
      return out;
    };
    let rows: StashNode[];
    try {
      const [, base, index, untracked = null] = (await text(stashParentsArgs(entry.sha))).trim().split(/\s+/);
      if (base === undefined || index === undefined) throw new Error(`${entry.sha.slice(0, 12)} is not a stash`);
      const [files, staged, other] = await Promise.all([
        text(stashFilesArgs(base, entry.sha)), text(stashStagedArgs(base, index)), untracked === null ? '' : text(stashUntrackedArgs(untracked))]);
      const content: StashContent = { base, index, untracked, files: stashFilesFrom(files, staged, other) };
      rows = content.files.map((file) => ({ kind: 'file', id: `${id}:${file.path}`, repository, entry, content, file }));
    } catch (error) {
      rows = [{ kind: 'unread', id: `${id}:`, reason: error instanceof Error ? error.message : String(error) }];
    }
    this.opened.set(id, rows);
    this.changed.fire();
  }

  /** A stash whose files could not be read is asked again when its row is opened again, not when the rows are drawn. */
  readAgain(node: StashNode): void {
    if (this.opened.get(node.id)?.[0]?.kind === 'unread') this.opened.delete(node.id);
  }

  getTreeItem(element: StashNode): vscode.TreeItem {
    if (element.kind === 'root') {
      const { repository } = element;
      const item = new vscode.TreeItem(repository.identity.label, vscode.TreeItemCollapsibleState.Expanded);
      item.id = element.id;
      const state = this.changes.rootState(repository);
      item.description = localise(rootBranch(state));
      item.iconPath = new vscode.ThemeIcon(rootIcon(state));
      item.tooltip = repository.root;
      item.contextValue = 'stashRoot';
      return item;
    }
    if (element.kind === 'unread') {
      const item = new vscode.TreeItem(vscode.l10n.t('Could not read the files of the stash: {0}', element.reason), vscode.TreeItemCollapsibleState.None);
      item.id = element.id;
      item.tooltip = element.reason;
      item.iconPath = new vscode.ThemeIcon('error');
      item.contextValue = 'stashUnread';
      return item;
    }
    const { entry } = element;
    if (element.kind === 'stash') {
      const item = new vscode.TreeItem(entry.message.split('\n')[0] || entry.ref, vscode.TreeItemCollapsibleState.Collapsed);
      item.id = element.id;
      item.description = entry.branch ?? vscode.l10n.t('detached HEAD');
      item.tooltip = [entry.message, `${entry.ref} · ${entry.sha.slice(0, 12)}`, new Date(entry.date).toLocaleString()].join('\n');
      item.contextValue = 'stash';
      return item;
    }
    const { file } = element;
    const item = new vscode.TreeItem(posix.basename(file.path), vscode.TreeItemCollapsibleState.None);
    item.id = element.id;
    const folder = posix.dirname(file.path);
    item.description = [folder === '.' ? '' : folder, file.originalPath === undefined ? '' : `← ${file.originalPath}`].filter(Boolean).join(' ');
    item.tooltip = `${file.path} — ${decorate(file.status).label}`;
    item.contextValue = file.status === 'deleted' ? 'stashFile.deleted' : 'stashFile';
    item.command = { command: 'gongjubao.openStashedFile', title: vscode.l10n.t('Compare with Local'), arguments: [element] };
    return item;
  }

  /** A stash's age, for the end of its row. */
  age(entry: StashEntry): string {
    return localise(stashAge(entry.date, Date.now()));
  }

  stashCount(repository: Repository): number {
    return this.entriesOf(repository).length;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.changed.dispose();
  }
}
