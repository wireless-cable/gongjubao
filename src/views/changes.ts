import { lastLine, gitReason } from '../core/git/delimited';
import * as vscode from 'vscode';
import { codeSpan } from '../core/markdown';
import { buildTree, filesIn, partlyStagedOnce, repositoryPathOf, type TreeNode, type ChangeEntry, type ChangesLayout } from '../core/changes/tree';
import { rootBranch, rootIcon, rootSpoken, rootStateOf, rootTooltip, type RootState } from '../core/changes/roots';
import { decorate, propagates, type ChangeStatus } from '../core/changes/decoration';
import { Inclusion } from '../core/changes/inclusion';
import { groupMark, isPartlyStaged, type Mark } from '../core/changes/rows';
import { hiddenOf, hiddenChangesOf } from '../commit/hidden';
import { isHidden, hiddenExcludes } from '../core/changes/hidden';
import { stageArgs, unstageArgs, unstageArgsUnborn, stageAllArgs, stageAllTrackedArgs } from '../core/changes/staging';
import { PATHSPEC_MAGIC_ENV } from '../core/git/invocation';
import { fanOut } from '../core/workspace/fanout';
import { repositoryPathFrom } from '../core/workspace/resolve';
import { parseVersion } from '../core/git/pathspec';
import { entriesFor } from '../core/changes/from-status';
import { read } from '../settings';
import { submoduleDescription } from '../core/repository/status';
import { actionRows, actionItem, operationRows, operationItem } from './changes-action';
import type { HeaderInfo } from '../core/conflicts/header';
import { conflictKind, conflictLabel, isDeletion } from '../core/conflicts/types';
import { repositoryColour } from '../core/workspace/identity';
import { orderByLabel } from '../core/workspace/scope';
import { localise } from '../l10n';
import { readFileSync } from 'node:fs';
import { conflictBlocksIn } from '../core/conflicts/markers';
import { markersLeftQuestion } from '../core/conflicts/framing';
import type { Repository, RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';

/**
 * The changes tree (REQ-CMT-010…015).
 *
 * One tree over every repository, each repository with changes a root row (REQ-CMT-101, REQ-CMT-102). The checkbox
 * state is managed here rather than by VS Code, because a directory's state is derived
 * from its files (REQ-CMT-012) and the platform's automatic propagation cannot express
 * that.
 */
export class ChangesView implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable {
  /** Set by `activate`; absent in the tests that build this view directly. */
  scope: { root: string | null } | undefined;

  private roots: TreeNode[] = [];
  /** Derived from the index on every refresh — never remembered (REQ-CMT-020), except a click in flight until the next refresh. */
  private inclusion = new Inclusion();
  private readonly changed = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  private entries: ChangeEntry[] = [];
  /** Refreshes so far, so a checkbox click knows whether git's publish already redrew. */
  private refreshes = 0;
  /** REQ-CMT-082: the changes the hidden lists keep out of the tree, at the last refresh. */
  hiddenCount = 0;
  private showIgnored = false;
  private flattened = false;
  /** Per repository, because `--pathspec-from-file` support is a property of the binary. */
  private readonly versions = new Map<string, ReturnType<typeof parseVersion>>();

  constructor(private readonly repositories: RepositoryManager) {
    this.subscriptions.push(repositories.onDidChange(() => this.refresh()));
    this.refresh();
  }

  /** REQ-CNF-005: show only conflicted files, so a big merge is navigable. */
  private conflictsOnly = false;
  /** REQ-TW-033: how many changes Filter by Conflicted File hides. */
  hiddenByFilter = 0;

  toggleConflictsOnly(): boolean {
    this.conflictsOnly = !this.conflictsOnly;
    this.refresh();
    return this.conflictsOnly;
  }

  /** REQ-TW-033: the filter in words: the repository in scope while others are open, Filter by Conflicted File. */
  filtered(): string | null {
    const root = this.scope?.root ?? null;
    const scoped = root !== null && this.repositories.all.length > 1
      ? this.repositories.all.find((repository) => repository.workspacePath === root)?.identity.label ?? root : '';
    const parts = [scoped, this.conflictsOnly ? vscode.l10n.t('conflicted files only') : ''].filter(Boolean);
    return parts.length === 0 ? null : vscode.l10n.t('Filtered: {0}', parts.join(', '));
  }

  /** Rebuild from the single `git status` each repository's state already holds. */
  refresh(): void {
    this.refreshes++;
    const resolver = this.repositories.resolver;
    // Per repository, against its own root, then concatenated — never pooled first.
    // REQ-LOG-106 / REQ-TW-004: the scope is a filter over the repositories whose entries
    // are gathered, applied *before* the tree is built so the tree's shape is the shape it
    // would have had with only those repositories open — never a combined tree with rows
    // hidden, which would leave empty directories standing.
    const scoped = this.scope?.root ?? null;
    const included = scoped === null
      ? this.repositories.all
      : this.repositories.all.filter((repository) => repository.workspacePath === scoped);

    // REQ-CMT-082: hidden paths are not in the tree or its counts; the view's description says how many.
    this.hiddenCount = 0;
    this.entries = included.flatMap((repository) => {
      const hidden = hiddenOf(repository);
      const status = hidden.length === 0 ? repository.state.status
        : { ...repository.state.status, entries: repository.state.status.entries.filter((entry) => !isHidden(entry.path, hidden)) };
      this.hiddenCount += hiddenChangesOf(repository).length;
      return entriesFor(repository.workspacePath, status, resolver, repository.offset);
    });
    // REQ-CMT-092: a file staged and changed again is one row, under Staged.
    this.entries = partlyStagedOnce(this.entries);

    // REQ-CNF-005: `Filter by conflicted file`, the specification's verified label. Applied here,
    // beside the scope filter and for the same reason — the tree is built from what survives
    // rather than built whole and then hidden, so no empty directories are left standing.
    const changed = (entries: readonly { status: string }[]) => entries.filter((entry) => entry.status !== 'ignored').length;
    const before = changed(this.entries);
    if (this.conflictsOnly) {
      this.entries = this.entries.filter((entry) => entry.status === 'conflicted');
    }
    // REQ-TW-033: the changed files the filter hides, for the empty page's words; an ignored one is no change.
    this.hiddenByFilter = before - changed(this.entries);

    // REQ-CMT-020: the index is the model, so the checkbox state is read from it.
    this.inclusion = Inclusion.fromIndex(this.entries);

    this.included = included;
    this.rebuild();
    void this.readHeaders(included);
  }

  /** REQ-CNF-035: the operation headers, by repository root, as last read. */
  private headers = new Map<string, HeaderInfo>();
  private included: readonly Repository[] = [];
  /** Set by `activate`: reads a repository's header (`readHeader`). */
  headerReader: ((repository: Repository) => Promise<HeaderInfo | null>) | undefined;
  /** Set by `activate`: a Modify waits for Amend there, so git's Continue is not offered (REQ-RWR-005). */
  modifyWaiting: ((repository: Repository) => boolean) | undefined;

  /** REQ-CNF-035: the header of each repository in an operation; the rows are built again only when one changed. */
  private async readHeaders(included: readonly Repository[]): Promise<void> {
    const reader = this.headerReader;
    if (!reader) return;
    const read = await Promise.all(included.map(async (repository) =>
      [repository.root, repository.state.operation === 'none' ? null : await reader(repository).catch(() => null)] as const));
    if (included !== this.included) return;
    const next = new Map(read.filter((entry): entry is readonly [string, HeaderInfo] => entry[1] !== null));
    if (JSON.stringify([...next]) === JSON.stringify([...this.headers])) return;
    this.headers = next;
    this.rebuild();
  }

  /** The one header while exactly one repository is in an operation, for the Accept tooltips (REQ-CNF-004). */
  get onlyHeader(): HeaderInfo | undefined {
    return this.headers.size === 1 ? [...this.headers.values()][0] : undefined;
  }

  /** REQ-CMT-101: the layout, `gongjubao.changes.layout`. */
  get layout(): ChangesLayout {
    return read<string>('changes.layout') === 'repositories' ? 'repositories' : 'sections';
  }

  private rebuild(): void {
    const layout = this.layout;
    this.roots = buildTree(this.entries, {
      showIgnored: this.showIgnored,
      flatten: this.flattened,
      layout,
      // REQ-CMT-102: the roots in the Repositories view's order.
      repositories: orderByLabel(this.included, (repository) => repository.identity.label)
        .map((repository) => ({ path: repository.workspacePath, label: repository.identity.label })),
    });
    // REQ-CNF-032, REQ-CNF-033: Resolve Conflicts or Continue, first and above every section; REQ-CNF-035: the
    // operation header above that. Repositories first (A): the first rows under the repository's root, when it has one.
    const top = [...operationRows(this.included, this.headers), ...actionRows(this.included, this.modifyWaiting)];
    const rootOf = (row: TreeNode) => layout === 'repositories' ? this.roots.find((each) => each.kind === 'repository' && each.path === row.path) : undefined;
    for (const row of [...top].reverse()) rootOf(row)?.children.unshift(row);
    this.roots.unshift(...top.filter((row) => rootOf(row) === undefined));
    this.changed.fire(undefined);
  }

  /** The repository of a `repository` row, an operation header or an action row (each has its workspace path). */
  repositoryOf(node: TreeNode): Repository | undefined {
    return node.kind === 'repository' || node.kind === 'operation' || node.kind === 'action'
      ? this.repositories.all.find((each) => each.workspacePath === node.path) : undefined;
  }

  /** Whether a row names its repository: with more than one open, as `operationItem` and `actionItem` do. */
  get namesRepositories(): boolean {
    return this.repositories.all.length > 1;
  }

  /** Resolves to the new state, which the adapter publishes for the check mark (DESIGN.md D12). */
  toggleIgnored(): boolean {
    this.showIgnored = !this.showIgnored;
    this.refresh();
    return this.showIgnored;
  }

  toggleFlatten(): boolean {
    this.flattened = !this.flattened;
    this.refresh();
    return this.flattened;
  }

  getChildren(element?: TreeNode): TreeNode[] {
    return element ? element.children : this.roots;
  }

  getTreeItem(node: TreeNode): vscode.TreeItem {
    const collapsible =
      node.children.length > 0
        // REQ-CMT-080: open, but a folder of more than 100 changes starts folded.
        ? node.folded === undefined
          ? vscode.TreeItemCollapsibleState.Expanded
          : vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None;

    const item = new vscode.TreeItem(node.label, collapsible);
    item.id = node.id;
    if (node.folded !== undefined) item.description = `(${node.folded})`;
    // REQ-EDT-031: an untracked file is the only one the ignore actions apply to, and a
    // menu can only tell them apart by the context value of the row itself.
    // A folder or section row carries its section too (`directory.unversioned`,
    // `section.staged`), so Stage is offered where there is something to stage and Unstage
    // where there is something staged (REQ-CMT-021).
    // A file row: `file.<status>`, and `.staged` after it in the Staged section, so the menu offers
    // Stage only where there is something to stage and Unstage only where something is staged.
    // REQ-CMT-092: a partly staged file's one row (under Staged) is `.partial`, offering both Stage and Unstage.
    // REQ-CNF-034: a conflict with a deleted side is `file.conflicted.deletion`, offering Keep Modified and Keep Deleted.
    // REQ-CMT-099: a Staged folder or section with a partly staged file under it is `.partial` too, offering Stage.
    item.contextValue = node.kind === 'file' && node.entry
      ? `file.${node.entry.status}${node.entry.partial !== undefined ? '.partial' : node.section === 'staged' ? '.staged'
        : node.entry.status === 'conflicted' && isDeletion(conflictKind(node.entry.conflict ?? '')) ? '.deletion' : ''}`
      // REQ-CMT-102: a root under a section is that section's (`repository.unstaged`); a root above its sections, `repository.all`.
      : node.kind === 'repository' && node.section === undefined ? 'repository.all'
        : `${node.kind}.${node.section}${node.section === 'staged' && filesIn(node).some(isPartlyStaged) ? '.partial' : ''}`;

    if (node.kind === 'action') return actionItem(node, item, this.repositories.all, this.roots);
    if (node.kind === 'operation') return operationItem(node, item, this.repositories.all);
    if (node.kind === 'repository') this.rootItem(node, item);

    if (node.kind === 'file' && node.entry) {
      const { entry } = node;
      item.resourceUri = this.uriFor(entry);
      // REQ-GIT-032: a gitlink is a pointer to another repository, and the row says so rather
      // than passing for a file.
      if (entry.submodule) item.iconPath = new vscode.ThemeIcon('file-submodule');
      // REQ-CNF-034, REQ-CNF-002: a conflict row says its type (*both modified*, *deleted by them*). REQ-CMT-102: no
      // repository name: the root row above says it.
      const described = [entry.status === 'conflicted' ? conflictLabel(entry.conflict ?? '') : '', this.describe(entry)].filter(Boolean).join('  ');
      if (described) item.description = described;
      item.tooltip = new vscode.MarkdownString(
        [
          codeSpan(entry.path),
          // REQ-CMT-096: *the hover says (partly staged)*.
          `${decorate(entry.status).label}${entry.originalPath ? ` from ${codeSpan(entry.originalPath)}` : ''}${isPartlyStaged(node) ? ` ${vscode.l10n.t('(partly staged)')}` : ''}`,
          `Repository: ${codeSpan(entry.repository === '' ? 'workspace' : entry.repository)}`,
        ].join('\n\n'),
      );
      /**
       * REQ-CMT-025: **the diff, not the source.**
       *
       * *"I expect that when I select the file in the commit window, to go directly to the
       * diff, where I then can select which changes and/or lines to stage for the commit."*
       * The diff is where REQ-CMT-030's hunk and line selection happens, so it is the surface
       * this window exists to reach; opening the file put one extra click between the user
       * and the only thing they came here to do.
       *
       * Which diff depends on the section, because a row's two interesting versions do:
       * an unstaged row is the index against the working tree, and a staged one is HEAD
       * against the index. Both commands already exist and take a tree node — this picks
       * between them rather than adding a third.
       *
       * The file itself is still one click away: **Show Local Version** is the menu's
       * open-the-source entry and now sits first in it.
       */
      // A conflicted row opens the three-way merge resolver (REQ-CNF-010),
      // never a diff — resolving is the only thing to do with it.
      // REQ-CNF-034: one with a deleted side has no text to merge, so its click lists the choices (REQ-CNF-002).
      item.command = entry.status === 'conflicted' && item.contextValue === 'file.conflicted.deletion'
        ? { command: 'gongjubao.resolveConflicts', title: 'Resolve Conflicts', arguments: [this.repositories.absoluteRoot(entry.repository)] }
        : entry.status === 'conflicted'
        ? { command: 'gongjubao.openMergeEditor', title: 'Open in Merge View', arguments: [item.resourceUri] }
        : {
          // A staged row opens the same staging view, its staged blocks
          // checked. VS Code's own diff has no boxes, so with `diff.viewer: native` it keeps HEAD ↔ Staged.
          // ponytail: read when the row is drawn; a changed setting takes effect at the next redraw of the rows.
          // REQ-CMT-092: a partly staged row opens Show Diff there too, which reaches the part not staged.
          command: entry.side === 'staged' && entry.partial === undefined && read<string>('diff.viewer') === 'native'
            ? 'gongjubao.compareStagedWithHead'
            : 'gongjubao.showDiff',
          title: 'Open Diff',
          arguments: [node],
        };
    } else if (node.kind === 'directory') {
      item.iconPath = vscode.ThemeIcon.Folder;
    }

    // REQ-CMT-024: checked when this row's content is in the index, empty otherwise.
    // Managed manually (REQ-CMT-012) because a group's state is derived from its rows and
    // the platform's automatic propagation cannot express that.
    if (node.kind !== 'file' && node.section === 'conflicts') return item;
    item.checkboxState =
      this.inclusion.stateOf(node) === 'checked'
        ? vscode.TreeItemCheckboxState.Checked
        : vscode.TreeItemCheckboxState.Unchecked;

    return item;
  }

  /**
   * REQ-CMT-092: the page's box. ✓ staged, – a file staged and changed again (it shows
   * once, under Staged), empty otherwise; a folder or section from its files. null where a row has no box: an
   * action row.
   */
  markOf(node: TreeNode): Mark | null {
    if (node.kind === 'action' || node.kind === 'operation') return null;
    // No box stages every conflicted file at once, markers and all; each file's own.
    if (node.kind !== 'file' && node.section === 'conflicts') return null;
    return groupMark(node, (file) => (file.entry?.partial !== undefined ? 'mixed' : this.inclusion.isIncluded(file) ? 'checked' : 'unchecked'));
  }

  /**
   * A submodule's pointer (REQ-GIT-032); the repository is its root row's (REQ-CMT-102). The status letter is not
   * repeated here: it is the file decoration's, once, at the right end (REQ-CMT-081).
   */
  private describe(entry: ChangeEntry): string {
    return entry.submodule ? localise(submoduleDescription(entry.submodule)) : '';
  }

  /** What a root row reads of its repository's state, with the operation header's branch (REQ-CNF-035). */
  rootState(repository: Repository): RootState {
    return rootStateOf(repository.state, this.headers.get(repository.root), Boolean(repository.stalled));
  }

  /** REQ-CNF-035: a repository's operation header facts, as last read; for the Repositories view's branch words. */
  headerOf(root: string): HeaderInfo | undefined {
    return this.headers.get(root);
  }

  /**
   * REQ-CMT-102: a repository's root row: the Repositories view's icon in the repository's colour (REQ-CMT-103), the
   * name, the branch as the description, its *↓ ↑* and count drawn by the page, and its words for a screen reader.
   */
  private rootItem(node: TreeNode, item: vscode.TreeItem): void {
    const repository = this.repositoryOf(node);
    if (!repository) return;
    const state = this.rootState(repository);
    item.description = localise(rootBranch(state));
    item.iconPath = new vscode.ThemeIcon(rootIcon(state), new vscode.ThemeColor(repositoryColour(repository.identity.slot)));
    item.accessibilityInformation = { label: rootSpoken(repository.identity.label, state, node.count ?? 0, node.section).map(localise).join(', ') };
    item.tooltip = new vscode.MarkdownString([
      `**${codeSpan(repository.identity.label)}** — ${codeSpan(repository.root)}`,
      ...rootTooltip(state, node.count ?? 0, node.section).map(localise),
    ].join('\n\n'));
  }

  uriFor(entry: ChangeEntry): vscode.Uri {
    const root = this.repositories.absoluteRoot(entry.repository);
    return vscode.Uri.file(root ? `${root}/${repositoryPathOf(entry)}` : entry.path);
  }

  /**
   * REQ-CMT-012 and REQ-CMT-021: checking a row stages it, unchecking unstages it.
   *
   * The checkbox does not record a preference — it performs the change, so what the user
   * sees is what `git status` reports (REQ-CMT-020).
   */
  async onDidChangeCheckbox(
    items: ReadonlyArray<[TreeNode, vscode.TreeItemCheckboxState]>,
  ): Promise<void> {
    const stage: string[] = [];
    const unstage: string[] = [];
    for (const [node, state] of items) {
      const checked = state === vscode.TreeItemCheckboxState.Checked;
      const files = filesIn(node);
      // What the rows showed before this click; it differs from the section only while a click is in flight.
      const shown = this.inclusion;
      // Every file under a clicked folder is drawn as asked at once, not only the folder.
      this.inclusion = this.inclusion.assuming(files, checked);
      for (const file of files) {
        // REQ-CMT-023: what a checkbox does is decided by the section its row sits in,
        // not by the new state alone. A file can be in both sections at once, and then
        // the two rows mean opposite things: checking the unstaged row stages what is
        // left in the working tree, unchecking the staged row unstages the index change.
        // The other two combinations ask for what is already true, and do nothing.
        // REQ-CMT-092: a partly staged row (–) is in Staged, and ticking it stages the rest.
        // A row clicked again before git has answered the first click is still in its old section, drawn as
        // the first click asked; the second click asks for the opposite of what it shows, and is queued behind the first.
        const pending = shown.isIncluded(file) !== (file.section === 'staged');
        if (checked && (file.section !== 'staged' || file.entry?.partial !== undefined || pending)) stage.push(file.path);
        else if (!checked && (file.section === 'staged' || pending)) unstage.push(file.path);
      }
    }
    await this.asAsked(items.map(([node]) => node), async () => {
      if (stage.length) await this.stage(stage);
      if (unstage.length) await this.unstage(unstage);
    });
  }

  /**
   * What a click on a row does around git, its + and − (REQ-CMT-096): the
   * rows already drawn as asked (`inclusion.assuming`), the view's progress bar while git works, and the index read
   * again after. `checked`: the rows' files are assumed staged; omitted, the caller assumed them already.
   */
  async asAsked(nodes: readonly TreeNode[], work: () => Promise<void>, checked?: boolean): Promise<void> {
    if (checked !== undefined) for (const node of nodes) this.inclusion = this.inclusion.assuming(filesIn(node), checked);
    // The clicked rows and what is under them, not the root.
    for (const node of nodes) this.changed.fire(node);
    const refreshes = this.refreshes;
    try {
      // The view's own progress bar while git works: rows drawn as asked are not yet a finished stage.
      await safeWindow.withProgress({ location: { viewId: 'gongjubao.changes' } }, work);
    } finally {
      // The assumption ends here, whatever git did: a refusal or a cancelled review changes no
      // state, so no publish comes to replace it, and the rows must not keep showing the asked
      // state over an index that says otherwise. A refresh since the click (the publish after git's change) already
      // read the index and ended it: a second one is a whole redraw for nothing (3 draws a click).
      if (this.refreshes === refreshes) this.refresh();
    }
  }

  /**
   * Which of `entries` git still lists as untracked, read now: one `git status` per repository over their paths (a file added to the index while a question was open is not deleted for good).
   */
  async stillUntracked(entries: readonly ChangeEntry[]): Promise<Set<ChangeEntry>> {
    const byRoot = new Map<string, ChangeEntry[]>();
    for (const entry of entries) {
      const root = this.repositories.absoluteRoot(entry.repository);
      if (root) byRoot.set(root, [...(byRoot.get(root) ?? []), entry]);
    }
    const out = new Set<ChangeEntry>();
    for (const [root, group] of byRoot) {
      const status = await this.repositories.git.text(
        ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...group.map(repositoryPathOf)], { cwd: root });
      // `-z`: a rename's source is a field of its own, with no `XY ` before it, so it is never read as `?? `.
      const untracked = new Set(status.split('\0').filter((record) => record.startsWith('?? ')).map((record) => record.slice(3)));
      for (const entry of group) if (untracked.has(repositoryPathOf(entry))) out.add(entry);
    }
    return out;
  }

  /** REQ-CMT-021, fanned out to whichever repositories the paths live in (REQ-GIT-034). */
  async stage(paths: readonly string[]): Promise<void> {
    if (!(await this.markersAccepted(paths))) return;
    await this.apply(paths, (repositoryPaths, version) => stageArgs(repositoryPaths, version), 'stage');
  }

  /**
   * REQ-CNF-036: a conflicted file whose text still has conflict blocks is staged only after
   * *Stage Anyway*; *Open in Merge View* opens the first in the merge view, and then, as on Cancel, nothing is staged.
   */
  private async markersAccepted(paths: readonly string[]): Promise<boolean> {
    const wanted = new Set(paths);
    const read = [...new Map(this.entries.filter((entry) => entry.status === 'conflicted' && wanted.has(entry.path))
      .map((entry) => [entry.path, entry])).values()]
      .map((entry) => {
        let text = '';
        try {
          text = readFileSync(this.uriFor(entry).fsPath, 'utf8');
        } catch {
          // Deleted, or not a file: no markers to stage.
        }
        return { entry, text };
      });
    // At the widths written in the file; the attribute does not say which one git wrote.
    const marked = read.map(({ entry, text }) => ({ entry, path: entry.path, count: conflictBlocksIn(text) }))
      .filter((file) => file.count > 0);
    if (marked.length === 0) return true;
    const anyway = vscode.l10n.t('Stage Anyway');
    const merge = vscode.l10n.t('Open in Merge View');
    const picked = await safeWindow.showWarningMessage(localise(markersLeftQuestion(marked)), { modal: true }, anyway, merge);
    if (picked === merge) await vscode.commands.executeCommand('gongjubao.openMergeEditor', this.uriFor(marked[0]!.entry));
    return picked === anyway;
  }

  async unstage(paths: readonly string[]): Promise<void> {
    await this.apply(paths, (repositoryPaths, version, unborn) =>
      unborn ? unstageArgsUnborn(repositoryPaths, version) : unstageArgs(repositoryPaths, version),
    'unstage');
  }

  async stageAll(tracked: boolean): Promise<void> {
    for (const repository of this.repositories.all) {
      // REQ-GIT-032: a nested repository is not its host's content, and a bare
      // `git add --all` would stage it as a gitlink.
      const nested = this.repositories.resolver
        .nestedWithin(repository.workspacePath)
        // As git at the root names it: through a containing repository's offset,
        // or the exclusion names a path that is not there and the nested repository is staged.
        .map((inner) => repositoryPathFrom(repository.offset,
          repository.workspacePath === '' ? inner.root : inner.root.slice(repository.workspacePath.length + 1)));
      // The one place pathspec magic is wanted: `:(exclude)<nested>` is how a nested
      // repository is kept out of `git add --all` (REQ-GIT-032). Everything else runs
      // with literal pathspecs; see `buildEnvironment`.
      // A cancelled page stops the other repositories' pages too.
      if (await this.run(
        repository.root,
        // REQ-CMT-082: and hidden paths are not staged by it.
        [...(tracked ? stageAllTrackedArgs(nested) : stageAllArgs(nested)), ...hiddenExcludes(hiddenOf(repository))],
        undefined,
        PATHSPEC_MAGIC_ENV,
      ) === false) break;
    }
    await this.repositories.rescan();
  }

  private async apply(
    paths: readonly string[],
    build: (repositoryPaths: string[], version: ReturnType<typeof parseVersion>, unborn: boolean) => { batches: string[][]; pathspecFile?: readonly string[] },
    verb: 'stage' | 'unstage',
  ): Promise<void> {
    // A submodule pointer row is staged in its host, not in the submodule its path names.
    const pointers = new Map(this.entries.filter((entry) => entry.submodule !== undefined).map((entry) => [entry.path, entry.repository]));
    const fan = fanOut(this.repositories.resolver, paths, pointers);
    // fanOut's contract: a path no repository owns is reported, never dropped in silence.
    if (fan.unresolved.length > 0) {
      void safeWindow.showWarningMessage(verb === 'stage'
        ? vscode.l10n.t('Stage was not started for {0}: no repository here holds it.', fan.unresolved.join(', '))
        : vscode.l10n.t('Unstage was not started for {0}: no repository here holds it.', fan.unresolved.join(', ')));
    }
    const total = fan.batches.reduce((sum, batch) => sum + batch.repositoryPaths.length, 0);
    let done = 0;
    for (const batch of fan.batches) {
      const root = this.repositories.absoluteRoot(batch.repository.root);
      if (!root) continue;
      const repository = this.repositories.all.find((candidate) => candidate.root === root);
      const plan = build(batch.repositoryPaths, await this.gitVersion(root), !repository?.state.hasCommits);
      for (const args of plan.batches) {
        // Older git: the first batch git refused stops the rest, here and in every other repository,
        // and says how far it got: the batches before it are applied.
        const these = plan.pathspecFile ?? args.slice(args.indexOf('--') + 1);
        const failed = await this.run(root, args, plan.pathspecFile?.join('\0'), undefined, true);
        // Cancel on a batch's review page stops the rest too, and is not an error. The
        // batches before it stay applied, so a part done is said, as information.
        if (failed === false) {
          if (done > 0) {
            void safeWindow.showInformationMessage(verb === 'stage'
              ? vscode.l10n.t('Staged {0} of {1} files; the rest was cancelled.', done, total)
              : vscode.l10n.t('Unstaged {0} of {1} files; the rest was cancelled.', done, total));
          }
          await this.repositories.rescan();
          return;
        }
        if (failed !== null) {
          void safeWindow.showErrorMessage(verb === 'stage'
            ? vscode.l10n.t('Staged {0} of {1} files; stopped at {2}: {3}', done, total, these[0] ?? '', failed)
            : vscode.l10n.t('Unstaged {0} of {1} files; stopped at {2}: {3}', done, total, these[0] ?? '', failed));
          await this.repositories.rescan();
          return;
        }
        done += these.length;
      }
    }
    await this.repositories.rescan();
  }

  private async gitVersion(root: string): Promise<ReturnType<typeof parseVersion>> {
    // Keyed by the git too, which a change of `git.path` swaps without a reload.
    const key = `${this.repositories.git.path}\0${root}`;
    const cached = this.versions.get(key);
    if (cached !== undefined) return cached;
    const version = parseVersion(await this.repositories.git.text(['--version'], { cwd: root }));
    this.versions.set(key, version);
    return version;
  }

  private async run(
    cwd: string,
    args: string[],
    stdin?: string,
    env?: Readonly<Record<string, string>>,
    quiet = false,
  ): Promise<string | null | false> {
    const result = await this.repositories.git.run(args, {
      cwd,
      intent: 'mutate',
      ...(stdin !== undefined ? { stdin } : {}),
      ...(env !== undefined ? { env } : {}),
    });
    // `false`: cancelled (Cancel on its review page), which is said by nobody here.
    if (result.cancelled) return false;
    if (result.exitCode !== 0) {
      // `quiet`: the caller says it, in its own words, with git's last line.
      if (!quiet) void safeWindow.showErrorMessage(vscode.l10n.t('Could not stage the changes: {0}.', gitReason(result)));
      return lastLine(result.stderr) || `git exited with ${result.exitCode}`;
    }
    return null;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
    this.changed.dispose();
  }
}

/**
 * Status badges and colours on the row (REQ-CMT-011).
 *
 * A `FileDecorationProvider` so the same badge appears in the Explorer and on editor
 * tabs, not only in this tree.
 */
export class ChangeDecorationProvider implements vscode.FileDecorationProvider, vscode.Disposable {
  private statuses = new Map<string, ChangeStatus>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri[] | undefined>();
  readonly onDidChangeFileDecorations = this.changed.event;

  update(byUri: ReadonlyMap<string, ChangeStatus>): void {
    const touched = new Set([...this.statuses.keys(), ...byUri.keys()]);
    this.statuses = new Map(byUri);
    this.changed.fire([...touched].map((path) => vscode.Uri.file(path)));
  }

  /** Repaint when the settings that say whether the built-in Git decorates change. */
  readonly watch = [
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('git.enabled') || event.affectsConfiguration('git.decorations.enabled')) this.changed.fire(undefined);
    }),
  ];

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    const status = this.statuses.get(uri.fsPath);
    // REQ-CMT-081: one letter per row. VS Code's git extension decorates the same files, and two
    // decorations read "M, M"; ours stands back while it decorates.
    if (!status || gitDecorates()) return undefined;
    const decoration = decorate(status);
    return {
      badge: decoration.badge,
      color: new vscode.ThemeColor(decoration.colour),
      tooltip: decoration.label,
      propagate: propagates(status),
    };
  }

  dispose(): void {
    for (const each of this.watch) each.dispose();
    this.changed.dispose();
  }
}

/**
 * Whether VS Code's built-in Git decorates files, read from its settings alone: asking whether that extension is
 * installed or active is what REQ-ARC-003 forbids (the gutter markers' rule). Known limit, as there:
 * with the built-in Git extension disabled while `git.enabled` stays on, no letter is drawn.
 */
export function gitDecorates(): boolean {
  const git = vscode.workspace.getConfiguration('git');
  return git.get<boolean>('enabled', true) && git.get<boolean>('decorations.enabled', true);
}
