import * as vscode from 'vscode';
import { linkableUpstream } from '../core/history/branch-link';
import { read, folderScope } from '../settings';
import { codeSpan } from '../core/markdown';
import { withheldText } from '../repository/folder-trust';
import type { Repository, RepositoryManager } from '../repository/manager';
import { unanswered, unansweredText } from '../core/git/invocation';
import { describeOperation } from '../core/repository/operation';
import {
  applyScope, describeScope, reconcileScope, scopeOf, searchList, orderByLabel,
  ALL_REPOSITORIES, type RepositoryScope,
} from '../core/workspace/scope';
import { colourRepositoryRow } from '../theme/repository-colour';
import type { ScalarMark } from '../scalar';
import { branchWords, rootIcon, rootStateOf, rootTracking } from '../core/changes/roots';
import type { HeaderInfo } from '../core/conflicts/header';
import { visibleText } from '../core/l10n/shown';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';

/** The most characters of git's words on a row. */
const WORDS_MAX = 1000;

/** Git's words in one line for a row and its tooltip, with a code for each hidden character. */
const shownWords = (text: string): string => {
  const line = visibleText(text.replace(/\s*\n\s*/g, ' '));
  return line.length > WORDS_MAX ? `${line.slice(0, WORDS_MAX - 1)}…` : line;
};

/**
 * The Repositories view in the Git container (REQ-TW-001, REQ-TW-004, REQ-TW-005).
 *
 * Every enabled repository, combined, with no repository having to be chosen first. The
 * scope filter narrows the list and changes nothing else.
 */

export class RepositoriesView implements vscode.TreeDataProvider<Repository>, vscode.Disposable {
  private scope: RepositoryScope = ALL_REPOSITORIES;
  /** REQ-TW-013. Empty means no filter — see `searchList` for why that is not "no rows". */
  private query = '';
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];
  /** REQ-GIT-061: whether a repository is registered with Scalar; undefined without `scalar`. */
  scalarMark: (root: string) => ScalarMark = () => undefined;
  /** REQ-CNF-035: a repository's operation header, for the branch a rebase works on (the Changes view reads it). */
  headerOf: (root: string) => HeaderInfo | undefined = () => undefined;

  /** Show again, for what the repositories' own events do not cover (Scalar's registrations). */
  refresh(): void {
    this.changed.fire();
  }

  constructor(private readonly repositories: RepositoryManager) {
    this.subscriptions.push(
      repositories.onDidChange((all) => {
        // A scope naming a repository that has gone falls back to the combined view.
        this.scope = reconcileScope(this.scope, all.map((repository) => repository.workspacePath));
        this.changed.fire();
      }),
      repositories.onDidChangeWithheld(() => this.changed.fire()),
    );
  }

  getChildren(element?: Repository): Repository[] {
    if (element) return [];
    // REQ-TW-004: a filter over the same rows, never a different shape.
    const scoped = applyScope([...this.repositories.all], this.scope, (repository) => repository.workspacePath);
    // REQ-TW-013: the search narrows what is *shown*; it is not a scope and changes
    // nothing outside this view.
    const shown = searchList(scoped, this.query, (repository) => repository.identity.label);
    // REQ-TW-023: ordered by the label this view shows — see `orderByLabel` for why sorting
    // anything behind the row would have moved nothing.
    return orderByLabel(shown, (repository) => repository.identity.label);
  }

  getTreeItem(repository: Repository): vscode.TreeItem {
    const { state, identity } = repository;
    const item = new vscode.TreeItem(identity.label, vscode.TreeItemCollapsibleState.None);

    // REQ-CMT-102: the branch words and *↓ ↑* a Changes root has, from one source.
    const root = rootStateOf(state, this.headerOf(repository.root), Boolean(repository.stalled));
    const branch = localise(branchWords(root));
    const tracking = rootTracking(root) ? `  ${rootTracking(root)}` : '';
    const changes = state.status.entries.filter((entry) => entry.unstaged !== 'ignored').length;
    item.description = `${branch}${tracking}${changes > 0 ? `  ${changes} change${changes === 1 ? '' : 's'}` : ''}`;
    // A status that did not answer is said on the row, not left as a blank state.
    if (repository.stalled) item.description = shownWords(repository.stalled);

    const readOnly = vscode.workspace.isTrusted && !this.repositories.git.trusts(repository.root);
    if (readOnly) item.description = `${item.description as string}  ${unanswered.has(repository.root) ? vscode.l10n.t('read-only: git did not answer') : vscode.l10n.t('read-only')}`;

    // REQ-TW-005: the repository path in the tooltip, and a stable colour.
    const operation = describeOperation(state.operation);
    const scalar = this.scalarMark(repository.root);
    if (scalar === 'registered') item.description = `${item.description as string}  ${vscode.l10n.t('Scalar')}`;
    item.tooltip = new vscode.MarkdownString(
      [
        // The label and git's words as code spans, where no link renders.
        `**${codeSpan(identity.label)}** — ${codeSpan(repository.root)}`,
        state.upstream ? `Tracking ${codeSpan(state.upstream)}` : 'No upstream branch',
        state.shallow ? '\n_Shallow clone — history is incomplete._' : '',
        repository.stalled ? `\n${codeSpan(shownWords(repository.stalled))}` : '',
        readOnly && unanswered.has(repository.root) ? `\n${codeSpan(shownWords(unansweredText(repository.root)))}` : readOnly ? `\n${vscode.l10n.t('Read-only until you say that you trust it: use Add Repository on its folder.')}` : '',
        scalar === 'registered' ? `\n${vscode.l10n.t('Registered with Scalar')}` : '',
        state.operation !== 'none'
          ? `\n**Mid-${state.operation}** — ${operation.actions.map((a) => operation.labels[a]).join(' · ')}`
          : '',
      ].filter(Boolean).join('\n\n'),
    );

    colourRepositoryRow(item, identity.slot, rootIcon(root));
    // `:scalar` registered, `:unscalar` not registered, nothing without `scalar` (REQ-GIT-060); then `:linkable`;
    // then REQ-GIT-070's `:shallow`, last, as its menu matches `/:shallow$/`.
    // REQ-EDT-058: `:linkable` when its upstream's remote is on a host whose pages are known.
    const linkable = !state.detached && linkableUpstream(state.upstream, repository.remoteUrls, read<Record<string, unknown>>('openOnRemote.hosts', folderScope(repository)));
    item.contextValue = `${state.operation !== 'none' ? 'repository:busy' : 'repository'}${scalar === 'registered' ? ':scalar' : scalar === 'unregistered' ? ':unscalar' : ''}${linkable ? ':linkable' : ''}${state.shallow ? ':shallow' : ''}`;
    return item;
  }

  /**
   * REQ-TW-004: the picker always offers the combined view, and it is the default.
   *
   * Returns what was picked so the caller can hand it to the shared scope as well: this
   * set only the list's own field, so the Log and Changes stayed on every repository.
   */
  async pickScope(): Promise<RepositoryScope | undefined> {
    const all = this.repositories.all;
    const items: Array<vscode.QuickPickItem & { root: string | null }> = [
      { label: 'All repositories', description: `${all.length} repositories`, root: null },
      ...all.map((repository) => ({
        label: repository.identity.label,
        description: repository.workspacePath,
        root: repository.workspacePath,
      })),
    ];
    const picked = await vscode.window.showQuickPick(items, {
      title: vscode.l10n.t('Filter by repository'),
      placeHolder: describeScope(this.scope, (root) => root),
    });
    if (!picked) return undefined;
    this.scope = picked.root === null ? ALL_REPOSITORIES : scopeOf([picked.root]);
    this.changed.fire();
    return this.scope;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
    this.changed.dispose();
  }
  /** REQ-TW-033: the search in words, which `extension.ts` shows as the tree's message; null without one. */
  filtered(): string | null {
    return this.query === '' ? null : vscode.l10n.t('Filtered: name contains {0}', this.query);
  }

  /** The words above the rows: the filter, and the repositories that are not read until the user trusts them. */
  message(): string {
    const { withheld } = this.repositories;
    const text = this.repositories.all.length === 0 || withheld.length === 0 ? null
      : `${withheldText(withheld)} ${vscode.l10n.t('Use Add Repository on its folder to trust it.')}`;
    return [this.filtered(), text].filter((each) => each !== null).join(' · ');
  }

  /**
   * REQ-TW-013: narrow the list to a search.
   *
   * An input box rather than a filter row inside the tree: `TreeViewOptions` has no find
   * option, and a fake row would be an item the tree could select, drag and reveal.
   */
  async search(): Promise<void> {
    const query = await safeWindow.showInputBox({
      title: vscode.l10n.t('Search repositories'),
      prompt: vscode.l10n.t('Substring of a repository name. Leave empty to show all.'),
      value: this.query,
    });
    if (query === undefined) return;
    this.query = query;
    this.changed.fire(undefined);
  }

}

