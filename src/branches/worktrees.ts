import * as vscode from 'vscode';
import { colourRepositoryRow } from '../theme/repository-colour';
import { lstat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { samePath } from '../core/repository/discovery';
import { withoutEndSlashes } from '../core/workspace/paths';
import { searchList } from '../core/workspace/scope';
import { worktreeSignals, worktreesCouldHaveChanged, type WorktreeSignal } from '../core/repository/state';
import {
  distinctWorktreeGroups, worktreeTops, worktreeDescription, worktreeTooltip,
  type NestedEntry, type Worktree, type WorktreeGroup,
} from '../core/branches/manage';
import { localise } from '../l10n';
import type { BranchManagement } from './manage';
import type { RepositoryManager } from '../repository/manager';
import { safeWindow, viewProgress } from '../notify/messages';

/**
 * The worktrees view (REQ-BRN-060).
 *
 * A real view rather than a quick pick, because the requirement says view and because a
 * worktree's state — locked, prunable — is something you want visible rather than
 * something you go and ask for.
 */
/** A row: the worktree, the repository whose `git worktree` acts on it, and the nested repositories it carries. */
export type WorktreeRow = Worktree & { readonly root: string; readonly nested: readonly NestedEntry[] };
type Element = WorktreeGroup | WorktreeRow;
const isRow = (element: Element): element is WorktreeRow => 'head' in element;
/** The folders open in this window, as a row's *this window* compares them. */
const openFolders = () => (vscode.workspace.workspaceFolders ?? []).map((folder) => withoutEndSlashes(folder.uri.fsPath));

export class WorktreesView implements vscode.TreeDataProvider<Element>, vscode.Disposable {
  /** REQ-TW-013. Empty means no filter, not no rows. */
  private query = '';

  private groups: WorktreeGroup[] = [];
  /** What the view last drew, as `refresh` compares it. */
  private drawn: string | undefined;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];

  /**
   * What the last `git worktree list` was run against (REQ-TW-014).
   *
   * Undefined until the first run, which is why `worktreesCouldHaveChanged` treats that case
   * as "yes": the view has nothing to show until it has asked once.
   */
  private signals: readonly WorktreeSignal[] | undefined;

  constructor(
    private readonly repositories: RepositoryManager,
    private readonly management: BranchManagement,
  ) {
    // REQ-TW-014: a repository change event is not on its own a reason to re-enumerate
    // worktrees. An unconditional `refresh()` would spawn a `git worktree list` on every save in
    // the working tree, for a list that could not have changed.
    this.subscriptions.push(repositories.onDidChange(() => void this.refreshIfStale()));
    void this.refresh();
  }

  /** Re-read only when something that feeds `git worktree list` has moved. */
  private async refreshIfStale(): Promise<void> {
    if (!worktreesCouldHaveChanged(this.signals, worktreeSignals(this.repositories.all))) return;
    await this.refresh();
  }

  /** The number of reads started, and the number of the read whose list is shown. */
  private reads = 0;
  private shownRead = 0;

  /**
   * REQ-TW-014: the unconditional read, for the refresh button and the first paint. Reads can end in any order: a
   * slower older one never puts its list over a newer one's.
   */
  async refresh(): Promise<void> {
    // Recorded *before* the await, so a change arriving while git runs is not mistaken for
    // one this run already covered.
    const all = this.repositories.all;
    this.signals = worktreeSignals(all);
    const read = ++this.reads;
    // Every top-level repository, not the first one; a nested repository, submodule or plain,
    // belongs to the worktree it is in and gets no rows, nor do its worktrees.
    // DESIGN §8.1: 532 ms over the stress workspace's 61 repositories (measured 2026-11-01).
    const exists = (path: string) => lstat(path).then(() => true, () => false);
    const groups = distinctWorktreeGroups(await viewProgress(['gongjubao.worktrees'], Promise.all(worktreeTops(all).map(async (top) => {
      const repository = all.find((each) => each.root === top.root)!;
      const worktrees = await this.management.worktreesOf(repository);
      // A linked worktree carries the nested repositories that are there: Create makes them, by hand they may not be.
      const carried = new Map(await Promise.all(worktrees.map(async (worktree) => [worktree.path,
        (await Promise.all(top.nested.map(async (nested) => (await exists(join(worktree.path, nested.path, '.git')) ? [nested] : []))))
          .flat()] as const)));
      return { root: repository.root, label: repository.identity.label, worktrees, carried };
    }))));
    if (read < this.shownRead) return;
    this.shownRead = read;
    // A redraw only for a list that changed. Each one makes VS Code forget the element behind a
    // row's handle until the tree has fetched again, and a click in that gap arrives as an empty selection, the window
    // unscoped. ponytail: a click racing a real change still lands in the gap; re-reading `worktreesTree.selection`
    // after the fetch would close it, if that is ever seen.
    // `carried` is a Map, serialised by its entries or every one would read `{}`; the folders open here are in the key
    // too, since a row's *this window* is read from them (`getTreeItem`).
    const key = JSON.stringify([groups, openFolders()], (_, each: unknown) => (each instanceof Map ? [...each] : each));
    if (key === this.drawn) return;
    this.drawn = key;
    this.groups = groups;
    this.changed.fire();
  }

  getChildren(element?: Element): Element[] {
    if (element && isRow(element)) return [];
    // One repository is the flat list it always was; several are grouped under their names.
    if (!element && this.groups.length !== 1) {
      return this.query === '' ? this.groups : this.groups.filter((group) => this.rows(group).length > 0);
    }
    const group = element ?? this.groups[0];
    return group ? this.rows(group) : [];
  }

  /** A row's heading when there are several repositories; the flat list has none (VS Code's `reveal` asks). */
  getParent(element: Element): Element | undefined {
    if (!isRow(element) || this.groups.length === 1) return undefined;
    return this.groups.find((group) => group.root === element.root);
  }

  /** REQ-TW-013: matched on the path *and* the branch, either being what somebody looks for. */
  private rows(group: WorktreeGroup): WorktreeRow[] {
    return searchList(group.worktrees, this.query, (worktree) => `${worktree.path} ${worktree.branch ?? ''}`)
      .map((worktree) => ({ ...worktree, root: group.root, nested: group.carried?.get(worktree.path) ?? [] }));
  }

  getTreeItem(element: Element): vscode.TreeItem {
    if (!isRow(element)) {
      const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Expanded);
      item.id = `repository:${element.root}`;
      item.tooltip = element.root;
      item.iconPath = new vscode.ThemeIcon('repo');
      // REQ-CMT-103: with several repositories (the only time this row is shown), its icon and name in its colour.
      const slot = this.repositories.all.find((each) => each.root === element.root)?.identity.slot;
      if (slot !== undefined) colourRepositoryRow(item, slot, 'repo');
      // Not `worktree…`: the row actions' menus match on that, and a heading is not a worktree.
      item.contextValue = 'worktreeRepository';
      return item;
    }
    const worktree = element;
    // The folder, the branch as its description with *this window* on a folder
    // open here and the state, the full path and what it carries in the tooltip.
    const item = new vscode.TreeItem(basename(worktree.path), vscode.TreeItemCollapsibleState.None);
    item.id = worktree.path;
    const open = openFolders().some((folder) => samePath(folder, worktree.path));
    item.description = localise(worktreeDescription(worktree, open));
    item.resourceUri = vscode.Uri.file(worktree.path);
    // REQ-BRN-069: the main checkout stays full, so its row is told apart from a linked worktree's (git lists it first).
    const main = this.groups.find((group) => group.root === element.root)?.worktrees[0]?.path === worktree.path;
    item.contextValue = worktree.prunable !== null ? 'worktree.prunable' : main ? 'worktree.main' : 'worktree';
    item.tooltip = new vscode.MarkdownString(worktreeTooltip(worktree, element.nested).map(localise).join('\n\n'));
    if (worktree.prunable !== null) item.iconPath = new vscode.ThemeIcon('warning');
    else if (worktree.locked) item.iconPath = new vscode.ThemeIcon('lock');
    else item.iconPath = new vscode.ThemeIcon('folder-opened');

    // No `command`: a click (or Enter) only selects, and the selection scopes this window
    // (REQ-LOG-106). A new window is the context menu's Open Worktree.
    return item;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
    this.changed.dispose();
  }
  /** REQ-TW-013: narrow the list to a search. */
  async search(): Promise<void> {
    const query = await safeWindow.showInputBox({
      title: vscode.l10n.t('Search worktrees'),
      prompt: vscode.l10n.t('Substring of a worktree path or branch. Leave empty to show all.'),
      value: this.query,
    });
    if (query === undefined) return;
    this.query = query;
    this.changed.fire(undefined);
  }

}
