import * as vscode from 'vscode';
import { visibleOnOneLine } from '../core/review/quote';
import { colourRepositoryRow } from '../theme/repository-colour';
import { basename } from 'node:path';
import { branchListArgs, parseBranchRefs, parseTrack, type BranchRef } from '../core/branches/popup';
import {
  localBranches, remoteTrackingBranches, branchOnRemote, localDescription, localWords, fetchedDescription,
  lsRemoteArgs, parseLsRemote, compareWithFetched, serverStateWords, logFilterFor, detachedWords,
  type ListedBranch, type ServerRow,
} from '../core/branches/list';
import { localise } from '../l10n';
import type { BranchManagement } from './manage';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { ScopeHolder } from '../workspace/scope-holder';
import { withoutEndSlashes } from '../core/workspace/paths';
import { gitReason } from '../core/git/delimited';
import { viewProgress } from '../notify/messages';
import { debounce, REFRESH_DEBOUNCE } from '../core/repository/debounce';

/**
 * The Branches view (REQ-BRN-080…083, DESIGN.md §11.2 placement B).
 *
 * Below Repositories, for the repository selected there; with none or several selected, one heading per
 * repository. Each repository has *Local*, one section per remote (the last fetch's remote-tracking refs)
 * and *Remote* per remote (what the server has now, asked with `git ls-remote` when the section is opened
 * and on Refresh, never polled).
 */

type Section = 'local' | 'remote' | 'server';
/** A row in the tree. Branch rows carry `root` and, for the commands, the `BranchRef` fields. */
export type BranchListNode =
  | { kind: 'repository'; root: string; label: string }
  | { kind: 'section'; root: string; section: Section; remote?: string | undefined }
  | { kind: 'folder'; root: string; section: Section; remote?: string | undefined; prefix: string; children: BranchListNode[] }
  | { kind: 'status'; root: string; remote: string; state: 'asking' | 'failed' | 'offline'; text: string }
  /** REQ-BRN-085: HEAD on a commit rather than a branch, first in Local. */
  | { kind: 'detached'; root: string; hash: string }
  | (ListedBranch & { root: string; worktree: string | null; label: string; path?: string });

/** What one repository's sections are drawn from. */
interface Listing {
  refs: BranchRef[];
  remotes: string[];
  /** Branch name → the other worktree that has it out. */
  worktrees: Map<string, string>;
  worktreePaths: Map<string, string>;
  fetchedAt: Date | null;
  /** REQ-BRN-085: HEAD's short hash when it is detached. */
  detached: string | null;
  /** HEAD as the repository's state had it when this was read: a change means the rows are stale. */
  head: string;
}

/** REQ-BRN-085: the scheme of a *gone* row's `resourceUri`, which only this view's decoration provider reads. */
const GONE = 'gongjubao-branch-gone';
const headOf = (repository: Repository) => `${repository.state.branch ?? ''}\0${repository.state.detached}`;
const grouped = () => vscode.workspace.getConfiguration('gongjubao.branches').get<boolean>('groupByPrefix', true);

/** The Remote section of one remote: not asked, asking, listed (with when), or failed. */
interface ServerListing {
  state: 'asking' | 'listed' | 'failed';
  rows: ServerRow[];
  at: Date | null;
  error: string;
}

const isBranch = (node: BranchListNode): node is Extract<BranchListNode, { kind: 'local' | 'remote' | 'server' }> =>
  node.kind === 'local' || node.kind === 'remote' || node.kind === 'server';

export class BranchListView implements vscode.TreeDataProvider<BranchListNode>, vscode.FileDecorationProvider, vscode.Disposable {
  private readonly listings = new Map<string, Listing>();
  /** Keyed `root\0remote`. Kept while the window lives, so an offline Refresh still shows the last answer. */
  private readonly servers = new Map<string, ServerListing>();
  private readonly changed = new vscode.EventEmitter<BranchListNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  /** Tier 2 waits on this: the last `ls-remote` started, settled. */
  asking: Promise<void> = Promise.resolve();

  constructor(
    private readonly repositories: RepositoryManager,
    private readonly management: BranchManagement,
    private readonly scope: ScopeHolder,
  ) {
    this.subscriptions.push(
      // Only a repository added or removed: a save fires this too, and must cost no git (IT-TW-014).
      repositories.onDidChange(() => this.followRepositories()),
      // A branch made, deleted or moved outside the view (a terminal, a fetch): that repository again,
      // coalesced, since a fetch of 1 500 tags moves 1 500 refs.
      repositories.onDidChangeRefs((root) => {
        this.stale.add(root);
        this.reread.trigger();
      }),
      { dispose: () => this.reread.cancel() },
      scope.onDidChangeScope(() => this.changed.fire(undefined)),
      // REQ-BRN-084: Group by Prefix, from the `…` menu or the settings.
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('gongjubao.branches.groupByPrefix')) this.changed.fire(undefined);
      }),
    );
    void this.refresh();
  }

  private readonly stale = new Set<string>();
  private readonly reread = debounce(() => {
    const roots = [...this.stale];
    this.stale.clear();
    void Promise.all(roots.map((root) => this.refresh(root)));
  }, REFRESH_DEBOUNCE);

  private followRepositories(): void {
    const roots = new Set(this.repositories.all.map((each) => each.root));
    for (const root of this.listings.keys()) if (!roots.has(root)) this.listings.delete(root);
    // Added, or HEAD moved (a checkout or a detach writes HEAD, not a ref, so no ref event says so; REQ-BRN-085).
    const stale = this.repositories.all.filter((each) => this.listings.get(each.root)?.head !== headOf(each)).map((each) => each.root);
    if (stale.length > 0) void Promise.all(stale.map((root) => this.refresh(root)));
    else this.changed.fire(undefined);
  }

  /**
   * The repositories in the view: those selected in Repositories or Worktrees, or every one. The scope holds
   * workspace paths, as every surface's does (`worktreeScope`); read against the filesystem roots it matched
   * nothing, so a selection emptied the view.
   */
  shown(): Repository[] {
    const selected = this.scope.roots(this.repositories.all.map((each) => each.workspacePath));
    return this.repositories.all.filter((each) => selected.includes(each.workspacePath));
  }

  /** REQ-TW-033: the filter in words while the scope leaves an open repository out. */
  filtered(): string | null {
    const shown = this.shown();
    if (shown.length === 0 || shown.length === this.repositories.all.length) return null;
    return vscode.l10n.t('Filtered: {0}', shown.map((repository) => repository.identity.label).join(', '));
  }

  /** The number of reads started, and for each root the number of the read whose list is shown. */
  private reads = 0;
  private readonly shownRead = new Map<string, number>();

  /**
   * Re-read the refs of every repository (local; the server is asked only by `askServer`). Reads can end in any
   * order: a slower older one never puts its list over a newer one's.
   */
  async refresh(only?: string): Promise<void> {
    const roots = typeof only === 'string' ? [only] : null;
    const read = ++this.reads;
    await Promise.all(this.repositories.all.filter((each) => !roots || roots.includes(each.root)).map(async (repository) => {
      const cwd = repository.root;
      const head = headOf(repository);
      const [listed, remotes, worktrees, fetchedAt, detached] = await Promise.all([
        this.repositories.git.records(branchListArgs(), { cwd }),
        this.repositories.git.remoteNames(cwd),
        this.management.worktreesOf(repository).catch(() => []),
        vscode.workspace.fs.stat(vscode.Uri.file(`${repository.gitDir}/FETCH_HEAD`)).then((stat) => new Date(stat.mtime), () => null),
        repository.state.detached ? this.repositories.git.text(['rev-parse', '--short', 'HEAD'], { cwd }).then((text) => text.trim() || null) : null,
      ]);
      if (read < (this.shownRead.get(cwd) ?? 0)) return;
      this.shownRead.set(cwd, read);
      const here = withoutEndSlashes(cwd);
      const others = worktrees.filter((worktree) => worktree.branch !== null && withoutEndSlashes(worktree.path) !== here);
      const branchOf = (worktree: { branch: string | null }) => worktree.branch!.replace(/^refs\/heads\//, '');
      this.listings.set(cwd, {
        refs: parseBranchRefs(listed.records), remotes, fetchedAt, detached, head,
        worktrees: new Map(others.map((worktree) => [branchOf(worktree), basename(worktree.path)])),
        worktreePaths: new Map(others.map((worktree) => [branchOf(worktree), worktree.path])),
      });
    }));
    this.changed.fire(undefined);
  }

  /**
   * REQ-BRN-081: ask the server once. While it answers the section shows *Asking origin…*; a failure is one
   * row with git's first line and Retry; a failure after an earlier answer keeps that answer, dimmed, with
   * its time.
   */
  askServer(root: string, remote: string): Promise<void> {
    const key = `${root}\0${remote}`;
    const before = this.servers.get(key);
    // One question at a time: an open and its first read, or Refresh pressed twice, ask once.
    if (before?.state === 'asking') return this.asking;
    this.servers.set(key, { state: 'asking', rows: before?.rows ?? [], at: before?.at ?? null, error: '' });
    this.changed.fire(undefined);
    let out = '';
    const run = viewProgress(['gongjubao.branches'], (async () => {
      const result = await this.repositories.git.run(lsRemoteArgs(remote), { cwd: root, onStdout: (chunk) => (out += chunk) });
      const fetched = remoteTrackingBranches(this.listings.get(root)?.refs ?? [], [remote])[0]?.refs ?? [];
      if (result.exitCode === 0) {
        this.servers.set(key, { state: 'listed', rows: compareWithFetched(parseLsRemote(out), fetched, remote), at: new Date(), error: '' });
      } else {
        this.servers.set(key, { state: 'failed', rows: before?.rows ?? [], at: before?.at ?? null, error: gitReason(result).split('\n')[0] ?? '' });
      }
      this.changed.fire(undefined);
    })());
    this.asking = Promise.resolve(run);
    return this.asking;
  }

  /** REQ-BRN-084 Ask the Servers Again from the title bar: every remote of the repositories shown. */
  askServers(): Promise<void> {
    return Promise.all(this.shown().flatMap((repository) =>
      (this.listings.get(repository.root)?.remotes ?? []).map((remote) => this.askServer(repository.root, remote)))).then(() => undefined);
  }

  /**
   * REQ-BRN-084 Search Branches: every branch row of the repositories shown, folders opened, a Remote section
   * only once it has been asked (searching is not a reason to call the server). Read through `getChildren`,
   * so each row's parent is known and `reveal` can open the way to it.
   */
  branchRows(): Extract<BranchListNode, { kind: 'local' | 'remote' | 'server' }>[] {
    const walk = (node: BranchListNode): BranchListNode[] => {
      if (isBranch(node)) return [node];
      if (node.kind === 'section' && node.section === 'server' && !this.servers.has(`${node.root}\0${node.remote}`)) return [];
      return this.getChildren(node).flatMap(walk);
    };
    return this.getChildren().flatMap(walk).filter(isBranch);
  }

  /** For `reveal` (a click's selection in tier 2): each row's parent, as `getChildren` last returned it. */
  private readonly parents = new WeakMap<BranchListNode, BranchListNode>();

  getChildren(element?: BranchListNode): BranchListNode[] {
    const children = this.childrenOf(element);
    if (element) for (const child of children) this.parents.set(child, element);
    return children;
  }

  private childrenOf(element?: BranchListNode): BranchListNode[] {
    if (!element) {
      const shown = this.shown();
      if (shown.length === 1) return this.sections(shown[0]!.root);
      return shown.map((repository) => ({ kind: 'repository', root: repository.root, label: repository.identity.label }));
    }
    switch (element.kind) {
      case 'repository': return this.sections(element.root);
      case 'section': return this.sectionRows(element);
      case 'folder': return element.children;
      default: return [];
    }
  }

  private sections(root: string): BranchListNode[] {
    const remotes = this.listings.get(root)?.remotes ?? [];
    return [
      { kind: 'section', root, section: 'local' },
      ...remotes.map((remote): BranchListNode => ({ kind: 'section', root, section: 'remote', remote })),
      ...remotes.map((remote): BranchListNode => ({ kind: 'section', root, section: 'server', remote })),
    ];
  }

  private sectionRows(section: Extract<BranchListNode, { kind: 'section' }>): BranchListNode[] {
    const listing = this.listings.get(section.root);
    if (!listing) return [];
    const { root } = section;
    if (section.section === 'local') {
      const detached: BranchListNode[] = listing.detached ? [{ kind: 'detached', root, hash: listing.detached }] : [];
      // `path`: Open Worktree reads it, as it does from a Worktrees row.
      return [...detached, ...this.folded(section, localBranches(listing.refs).map((ref) => ({
        kind: 'local', ref, root, worktree: listing.worktrees.get(ref.name) ?? null, label: ref.name,
        ...(listing.worktreePaths.has(ref.name) ? { path: listing.worktreePaths.get(ref.name)! } : {}),
      })))];
    }
    const remote = section.remote!;
    if (section.section === 'remote') {
      const refs = remoteTrackingBranches(listing.refs, [remote])[0]?.refs ?? [];
      return this.folded(section, refs.map((ref) => ({ kind: 'remote', remote, ref, root, worktree: null, label: branchOnRemote(ref, remote) })));
    }
    const server = this.servers.get(`${root}\0${remote}`);
    // REQ-BRN-081: VS Code asks for a section's rows only once it is open (clicked, or restored open), so
    // that is when the server is asked; the answer comes back through `onDidChangeTreeData`.
    if (!server) {
      void this.askServer(root, remote);
      return [];
    }
    const status: BranchListNode[] = [];
    if (server.state === 'asking') status.push({ kind: 'status', root, remote, state: 'asking', text: vscode.l10n.t('Asking {0}…', remote) });
    if (server.state === 'failed') {
      status.push({ kind: 'status', root, remote, state: 'failed', text: vscode.l10n.t('Could not reach {0}: {1}', remote, server.error) });
      if (server.at) status.push({ kind: 'status', root, remote, state: 'offline', text: vscode.l10n.t('Last listed {0}', server.at.toLocaleTimeString()) });
    }
    return [...status, ...this.folded(section, server.rows.map((row) => ({ kind: 'server', remote, row, root, worktree: null, label: row.name })))];
  }

  /** REQ-BRN-004's rule: names sharing a first segment with another fold under a `folder` row. */
  private folded(section: Extract<BranchListNode, { kind: 'section' }>, rows: BranchListNode[]): BranchListNode[] {
    if (!grouped()) return rows;
    const label = (row: BranchListNode) => (isBranch(row) ? row.label : '');
    const prefixOf = (row: BranchListNode) => (label(row).includes('/') ? label(row).slice(0, label(row).indexOf('/')) : '');
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(prefixOf(row), (counts.get(prefixOf(row)) ?? 0) + 1);
    const out: BranchListNode[] = [];
    const folders = new Map<string, Extract<BranchListNode, { kind: 'folder' }>>();
    for (const row of rows) {
      const prefix = prefixOf(row);
      if (prefix === '' || (counts.get(prefix) ?? 0) < 2 || !isBranch(row)) {
        out.push(row);
        continue;
      }
      let folder = folders.get(prefix);
      if (!folder) {
        folder = { kind: 'folder', root: section.root, section: section.section, remote: section.remote, prefix, children: [] };
        folders.set(prefix, folder);
        out.push(folder);
      }
      folder.children.push({ ...row, label: row.label.slice(prefix.length + 1) });
    }
    return out;
  }

  getParent(node: BranchListNode): BranchListNode | undefined {
    return this.parents.get(node);
  }

  /** The row, with a hidden character of a name as its code; the node keeps the name. */
  getTreeItem(node: BranchListNode): vscode.TreeItem {
    const item = this.itemOf(node);
    const shown = visibleOnOneLine(typeof item.label === 'string' ? item.label : item.label?.label ?? '');
    item.label = typeof item.label === 'string' ? shown : { label: shown, highlights: [[0, shown.length]] };
    if (typeof item.description === 'string') item.description = visibleOnOneLine(item.description);
    if (typeof item.tooltip === 'string') item.tooltip = visibleOnOneLine(item.tooltip);
    if (item.accessibilityInformation) item.accessibilityInformation = { label: visibleOnOneLine(item.accessibilityInformation.label) };
    return item;
  }

  private itemOf(node: BranchListNode): vscode.TreeItem {
    const state = vscode.TreeItemCollapsibleState;
    switch (node.kind) {
      case 'repository': {
        const item = new vscode.TreeItem(node.label, state.Expanded);
        item.id = `branches:${node.root}`;
        item.iconPath = new vscode.ThemeIcon('repo');
        // REQ-CMT-103: with several repositories (the only time this row is shown), its icon and name in its colour.
        const slot = this.repositories.all.find((each) => each.root === node.root)?.identity.slot;
        if (slot !== undefined) colourRepositoryRow(item, slot, 'repo');
        item.tooltip = node.root;
        item.contextValue = 'branchListRepository';
        return item;
      }
      case 'section': return this.sectionItem(node);
      case 'detached': {
        // REQ-BRN-085: a `git-commit` row with the short hash, highlighted as the checked-out branch is.
        const item = new vscode.TreeItem({ label: node.hash, highlights: [[0, node.hash.length]] }, state.None);
        item.id = `branches:${node.root}:detached`;
        item.iconPath = new vscode.ThemeIcon('git-commit');
        item.description = vscode.l10n.t('detached HEAD');
        item.accessibilityInformation = { label: localise(detachedWords(node.hash)) };
        item.contextValue = 'branchListDetached';
        return item;
      }
      case 'folder': {
        const item = new vscode.TreeItem(node.prefix, state.Expanded);
        item.id = `branches:${node.root}:${node.section}:${node.remote ?? ''}:folder:${node.prefix}`;
        item.iconPath = new vscode.ThemeIcon('folder');
        item.contextValue = 'branchListFolder';
        return item;
      }
      case 'status': {
        const item = new vscode.TreeItem(node.text, state.None);
        item.id = `branches:${node.root}:server:${node.remote}:status:${node.state}`;
        item.iconPath = node.state === 'asking' ? new vscode.ThemeIcon('loading~spin')
          : node.state === 'failed' ? new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground'))
            : new vscode.ThemeIcon('history', new vscode.ThemeColor('disabledForeground'));
        if (node.state === 'failed') {
          item.contextValue = 'branchListServerFailed';
          item.command = { command: 'gongjubao.branchList.refreshRemote', title: vscode.l10n.t('Retry'), arguments: [node] };
          item.tooltip = vscode.l10n.t('{0} (click to retry)', node.text);
        }
        return item;
      }
      default: return this.branchItem(node);
    }
  }

  private sectionItem(node: Extract<BranchListNode, { kind: 'section' }>): vscode.TreeItem {
    const state = vscode.TreeItemCollapsibleState;
    const listing = this.listings.get(node.root);
    if (node.section === 'local') {
      const item = new vscode.TreeItem(vscode.l10n.t('Local'), state.Expanded);
      item.id = `branches:${node.root}:local`;
      item.description = String(listing ? localBranches(listing.refs).length : 0);
      item.contextValue = 'branchListSection';
      return item;
    }
    const remote = node.remote!;
    if (node.section === 'remote') {
      const item = new vscode.TreeItem(remote, state.Collapsed);
      item.id = `branches:${node.root}:remote:${remote}`;
      const count = listing ? (remoteTrackingBranches(listing.refs, [remote])[0]?.refs.length ?? 0) : 0;
      item.description = localise(fetchedDescription(listing?.fetchedAt ?? null, new Date(), count));
      item.iconPath = new vscode.ThemeIcon('cloud');
      item.contextValue = 'branchListSection';
      return item;
    }
    // REQ-BRN-081: closed and not asked until opened; the tooltip says it is a network call.
    const item = new vscode.TreeItem(vscode.l10n.t('Remote'), state.Collapsed);
    item.id = `branches:${node.root}:server:${remote}`;
    item.description = remote;
    item.iconPath = new vscode.ThemeIcon('globe');
    item.tooltip = vscode.l10n.t('What {0} has now. Opening this asks the server (git ls-remote); Refresh asks again.', remote);
    item.contextValue = 'branchListServer';
    return item;
  }

  private branchItem(node: Extract<BranchListNode, { kind: 'local' | 'remote' | 'server' }>): vscode.TreeItem {
    const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
    if (node.kind === 'server') {
      item.id = `branches:${node.root}:server:${node.remote}:${node.row.name}`;
      const words = localise(serverStateWords(node.row));
      item.description = words;
      item.iconPath = new vscode.ThemeIcon('globe', new vscode.ThemeColor(node.row.state === 'moved' ? 'gitDecoration.modifiedResourceForeground'
        : node.row.state === 'notFetched' ? 'gitDecoration.untrackedResourceForeground'
          : node.row.state === 'deleted' ? 'gitDecoration.deletedResourceForeground' : 'foreground'));
      item.accessibilityInformation = { label: `${node.row.name}, ${words}` };
      item.contextValue = node.row.state === 'notFetched' ? 'branchListServerBranch' : 'branchListServerBranch.fetched';
      return item;
    }
    const ref = node.ref;
    item.id = `branches:${node.root}:${ref.ref}`;
    item.tooltip = ref.ref;
    if (node.kind === 'remote') {
      item.iconPath = new vscode.ThemeIcon('cloud');
      item.description = ref.hash;
      item.accessibilityInformation = { label: `${ref.name}, ${vscode.l10n.t('fetched copy of {0} on {1}', branchOnRemote(ref, node.remote), node.remote)}` };
      item.contextValue = 'branchListRemoteBranch';
      return item;
    }
    const tracking = parseTrack(ref.track, ref.upstream);
    item.description = localDescription(ref, node.worktree);
    item.accessibilityInformation = { label: localWords(ref, node.worktree).map(localise).join(', ') };
    if (ref.current) {
      item.iconPath = new vscode.ThemeIcon('check');
      item.label = { label: node.label, highlights: [[0, node.label.length]] };
    } else if (node.worktree !== null) item.iconPath = new vscode.ThemeIcon('folder-opened');
    else item.iconPath = new vscode.ThemeIcon('git-branch');
    if (tracking.gone) {
      item.tooltip = vscode.l10n.t('{0}: its upstream {1} is gone from the remote (deleted there, and pruned here).', ref.name, ref.upstream ?? '');
      // REQ-BRN-085: the label in the warning colour, through `provideFileDecoration`.
      item.resourceUri = vscode.Uri.from({ scheme: GONE, path: `/${ref.ref}`, query: node.root });
    }
    item.contextValue = ref.current ? 'branchListHead' : node.worktree !== null ? 'branchListWorktreeBranch' : 'branchListLocalBranch';
    return item;
  }

  /** REQ-BRN-085: *gone* on a branch whose upstream was deleted on the remote and pruned here. */
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== GONE) return undefined;
    return { color: new vscode.ThemeColor('list.warningForeground'), tooltip: vscode.l10n.t('upstream gone'), propagate: false };
  }

  /** REQ-BRN-082: what a selection sets the Log's branch filter to (`[]` clears it), or null for nothing. */
  filterFor(selection: readonly BranchListNode[]): string[] | null {
    // Rows that are no branch (a section, a folder) set nothing; an emptied selection clears.
    if (selection.length === 0) return [];
    const branches = selection.filter(isBranch);
    return branches.length === 0 ? null : logFilterFor(branches);
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
    this.changed.dispose();
  }
}

export { isBranch as isListedBranch };

/**
 * A Branches row as the commands the Log's ref chips and the branches popup already run read it
 * (REQ-BRN-083: the view reuses them): the `BranchRef` with the row's repository. A server row stands for
 * its remote-tracking ref (`origin/x`), which exists only once fetched. Anything else is passed through.
 */
export function asBranchArgument(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const node = value as Partial<BranchListNode>;
  if (node.kind === 'local' || node.kind === 'remote') {
    const { ref, root } = node as Extract<BranchListNode, { kind: 'local' }>;
    return { ...ref, root };
  }
  // REQ-BRN-085: New Branch From… on a detached HEAD starts from its commit.
  if (node.kind === 'detached') return { name: (node as Extract<BranchListNode, { kind: 'detached' }>).hash, root: node.root };
  if (node.kind === 'server') {
    const { remote, row, root } = node as Extract<BranchListNode, { kind: 'server' }>;
    return { name: `${remote}/${row.name}`, ref: `refs/remotes/${remote}/${row.name}`, upstream: null, hash: row.hash ?? '', current: false, track: '', root };
  }
  return value;
}
