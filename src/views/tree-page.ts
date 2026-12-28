import * as vscode from 'vscode';
import {
  visibleRows, rowContext, rowIdOf, isFromTreePage, type EmptyText, type RowAction, type FromTreePage, type PickMode, type ToTreePage, type TreeRow,
} from '../core/tree-page';
import { createNonce, inlineScript, scriptPayload, webviewDocument } from '../core/log/csp';
import { pageFile } from '../page-files';
import { PageQuestions } from '../notify/question';
import type { Asking, Confirmed, Question, ToQuestion } from '../core/question';
import { onPageMessage } from './page-focus';
import { repositoryNames } from '../theme/repository-colour';

const NO_CANCEL = new vscode.CancellationTokenSource().token;

/** What a tree page draws: a tree data provider's own `getChildren` and `getTreeItem`, read as they are. */
export interface TreeSource<T> {
  getChildren(element?: T): T[];
  getTreeItem(element: T): vscode.TreeItem;
  getParent?(element: T): T | undefined;
  readonly onDidChangeTreeData: vscode.Event<unknown>;
  /** REQ-TW-033: the view's filter in words, or null while it shows everything. */
  filtered?(): string | null;
}

export interface TreePageOptions {
  viewId: string;
  /** The page's element id. */
  page: string;
  /** Its script and style, `out/<script>.js` and `out/<script>.css`: `tree` for a page with nothing of its own. */
  script: string;
  title: string;
  mode: PickMode;
  /** The row actions' titles by command, with their keys when they have one. */
  actionTitle?: (command: string) => string;
  /** The words that the page's own script draws, localised, by the names it reads them under. */
  texts?: Readonly<Record<string, string>>;
}

/** Codicons the pages draw (`src/webview/icons.ts`), by the name a tree item's `ThemeIcon` gives. */
const GLYPHS: Record<string, string> = {
  repo: 'repo', 'git-commit': 'commit', 'git-branch': 'branch', folder: 'folder', 'folder-opened': 'folder', cloud: 'cloud',
  globe: 'globe', 'loading~spin': 'loading', error: 'error', history: 'history', check: 'check', lock: 'lock', warning: 'warning',
};

/**
 * A tree view drawn as a webview page (Changes, Branches and Worktrees).
 *
 * The rows are still the tree data provider's: this draws `getChildren` and `getTreeItem` as a page, so the words, the
 * context values and the click commands are the tree's own. It stands where the `TreeView` stood, with the parts of
 * one the extension and its tests used: `selection`, `reveal`, `description`, `onDidChangeSelection`,
 * `onDidExpandElement` and visibility. What the native tree gave for free is here: which rows are open, the
 * selection, the focus, the right-click menu (VS Code's webview menu over each row's `data-vscode-context`) and the
 * row actions on hover.
 */
export class TreePage<T, R extends TreeRow = TreeRow> implements vscode.WebviewViewProvider, vscode.Disposable, Asking {
  protected view: vscode.WebviewView | undefined;
  /** Rows the user opened or closed, by id; any other row is as the tree item says. */
  protected readonly opened = new Map<string, boolean>();
  protected selectedIds: string[] = [];
  protected byId = new Map<string, T>();
  /** Whether the view shows this page's rows: the tabs of the Changes view are two pages on one view. */
  private showing = true;
  /** The rows last drawn, so a command from the page finds what it was offered. */
  protected drawn: R[] = [];
  /** The last draw's row actions by `viewItem`. */
  private actionTable: Record<string, RowAction[]> = Object.create(null);
  protected emptyState: EmptyText | null = null;
  private descriptionText = '';
  protected readonly subscriptions: vscode.Disposable[] = [];
  private readonly visibility = new vscode.EventEmitter<boolean>();
  readonly onDidChangeVisibility = this.visibility.event;
  private readonly selectionChanged = new vscode.EventEmitter<{ selection: readonly T[] }>();
  /** As `TreeView.onDidChangeSelection`: the page's selection (in `choose` mode, what is chosen) changed. */
  readonly onDidChangeSelection = this.selectionChanged.event;
  private readonly expanded = new vscode.EventEmitter<{ element: T }>();
  readonly onDidExpandElement = this.expanded.event;
  /** The message last posted; only the last, as 50 of them held 112 MB at 5 000 files. */
  private last: ToTreePage<R> | undefined;
  private scheduled = false;
  /** A change came while no page was showing: drawn when one shows, or when something reads the rows. */
  private stale = false;
  /** The tree items of the draw under way, so each node's is read once. */
  private items: Map<T, vscode.TreeItem> | null = null;
  /** The selection the host set (a reveal), sent with the next draw. */
  private pushSelection: { focus: string | null } | null = null;

  /** The questions over the page. Two pages on one view share them, as they share the page's script. */
  protected questions = new PageQuestions({
    visible: () => this.visible,
    post: (message) => void this.view?.webview.postMessage(message),
    focus: () => this.view?.show(false),
  });

  constructor(
    protected readonly extensionUri: vscode.Uri,
    protected readonly source: TreeSource<T>,
    protected readonly options: TreePageOptions,
  ) {
    // Also on a show: the page is a new one, and no question is asked before its own `ready`, which would cancel it.
    this.subscriptions.push(this.onDidChangeVisibility(() => this.questions.gone()));
    this.subscriptions.push(source.onDidChangeTreeData(() => this.publish()));
  }

  get viewId(): string {
    return this.options.viewId;
  }

  /** Whether a row of this page has the id (a command's row context names one). */
  owns(id: string): boolean {
    this.fresh();
    return this.byId.has(id);
  }

  get visible(): boolean {
    return this.view?.visible ?? false;
  }

  /**
   * The page that asks what an action asks: this one, when the action started here. That is on `row`, a row of this page,
   * or on nothing (a key, the title bar or the Command Palette).
   */
  asks(row: unknown): Asking | undefined {
    return row === undefined || [...this.byId.values()].includes(row as T) ? this : undefined;
  }

  /** REQ-NTF-021: whether a question can be asked over this page: the user sees it, with the rows the question is about. */
  get canAsk(): boolean {
    return this.showing && this.questions.canAsk;
  }

  /** REQ-NTF-021: asks over the page, which takes the keyboard focus. Undefined on Cancel, and when the page goes away. */
  ask(question: Question): Promise<Confirmed | 'low' | undefined> {
    return this.questions.ask(question);
  }

  /** Tier 2, which cannot read the page: the question last posted. */
  get question(): ToQuestion | undefined {
    return this.questions.last;
  }

  get description(): string {
    return this.descriptionText;
  }

  set description(text: string) {
    this.descriptionText = text;
    if (this.view) this.view.description = text;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.questions.gone();
    this.view = view;
    view.description = this.descriptionText;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    const nonce = createNonce();
    const { page, script, title, mode, texts } = this.options;
    view.webview.html = webviewDocument(
      { cspSource: view.webview.cspSource, nonce, title, style: pageFile(this.extensionUri, `${script}.css`) },
      `<div id="${page}" class="tree" role="tree" tabindex="0" aria-multiselectable="${mode !== 'single'}"></div>
<div id="empty" hidden></div>${texts ? `
<script type="application/json" id="page-text">${scriptPayload(texts)}</script>` : ''}
${inlineScript(nonce, pageFile(this.extensionUri, `${script}.js`))}`,
    );
    onPageMessage(view, (raw: unknown) => {
      if (!this.accepts(raw)) {
        console.warn(`gongjubao: discarded an unrecognised ${title} page message`);
        return;
      }
      void this.receive(raw as FromTreePage).catch((error: unknown) => console.warn(`gongjubao: ${title} page`, error));
    });
    // IT-PERF-116: nothing drawn on show. The page is not retained (REQ-ARC-033), so a show is a new
    // page whose `ready` draws; a draw here as well sent every row twice (2 MB for 5 000 branches).
    view.onDidChangeVisibility(() => this.visibility.fire(view.visible));
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
      this.visibility.fire(false);
    });
    this.visibility.fire(view.visible);
  }

  /** The page's messages a subclass adds to the shared ones. */
  protected accepts(raw: unknown): boolean {
    return isFromTreePage(raw);
  }

  /** The page's messages; public for tier 2, which cannot click inside a webview. */
  async receive(message: FromTreePage): Promise<void> {
    if (message.type === 'answer') {
      this.questions.answer(message);
      return;
    }
    if (message.type !== 'ready') this.fresh();
    switch (message.type) {
      case 'ready':
        this.questions.ready();
        // The page asked, so it shows: drawn whether or not VS Code has said it is visible yet.
        this.draw();
        return;
      case 'select': {
        const ids = message.ids.filter((id) => this.byId.has(id));
        const changed = ids.join('\0') !== this.selectedIds.join('\0');
        this.selectedIds = ids;
        if (changed) this.selectionChanged.fire({ selection: this.selection });
        return;
      }
      case 'expand': {
        this.opened.set(message.id, message.open);
        const node = this.byId.get(message.id);
        if (message.open && node !== undefined) this.expanded.fire({ element: node });
        this.publish();
        return;
      }
      case 'open': {
        const node = this.byId.get(message.id);
        const command = node !== undefined ? this.source.getTreeItem(node).command : undefined;
        if (command) await vscode.commands.executeCommand(command.command, ...(command.arguments ?? []));
        return;
      }
      case 'action': {
        // Only what the row was offered: the page cannot name a command of its own.
        const row = this.drawn.find((each) => each.id === message.id);
        if (!row || !this.actionTable[row.viewItem]?.some((action) => action.command === message.command)) return;
        await vscode.commands.executeCommand(message.command, rowContext(row.id, row.viewItem));
        return;
      }
      case 'link': {
        if (!this.emptyState?.links.some((link) => link.command === message.command)) return;
        await vscode.commands.executeCommand(message.command);
        return;
      }
    }
  }

  /** The selected rows (in `choose` mode the chosen ones), as a tree's `selection` gave them. */
  get selection(): readonly T[] {
    this.fresh();
    return this.selectedIds.flatMap((id) => (this.byId.has(id) ? [this.byId.get(id)!] : []));
  }

  /**
   * As `TreeView.reveal`: opens the row's ancestors, and with `select` makes it the selection (firing
   * `onDidChangeSelection`); `expand` opens the row itself. The page scrolls it into view.
   */
  async reveal(node: T, options: { select?: boolean; focus?: boolean; expand?: boolean } = {}): Promise<void> {
    this.draw();
    const id = this.idOf(node);
    for (let parent = this.source.getParent?.(node); parent !== undefined; parent = this.source.getParent?.(parent)) this.opened.set(this.idOf(parent), true);
    if (options.expand) {
      this.opened.set(id, true);
      this.expanded.fire({ element: node });
    }
    this.draw();
    if (options.select !== false && this.byId.has(id)) {
      const changed = this.selectedIds.join('\0') !== id;
      this.selectedIds = [id];
      if (changed) this.selectionChanged.fire({ selection: this.selection });
    }
    this.pushSelection = { focus: this.byId.has(id) ? id : null };
    this.draw();
    if (options.focus) this.view?.show(false);
  }

  /** Closes every row, as a tree's Collapse All does. */
  collapseAll(): void {
    this.fresh();
    for (const id of this.byId.keys()) this.opened.set(id, false);
    this.publish();
  }

  /**
   * The rows a command acts on, from what it was handed: the row context of this page's menu or row action, which
   * acts on the selection when the row is in it; else a tree node and the selection as a tree handed them. Without any,
   * the selection, unless another tab's rows show in its place: nothing acts on a selection that the user cannot see.
   */
  rowsOf(node?: unknown, selected?: unknown, byPath = false): T[] {
    this.fresh();
    const id = rowIdOf(node);
    if (id !== null) {
      const row = this.nodeOf(id, byPath);
      if (row === undefined) return [];
      return this.selectedIds.includes(id) ? [...this.selection] : [row];
    }
    if (Array.isArray(selected) && selected.length > 0) return selected as T[];
    if (node !== undefined && node !== null && typeof node === 'object') return [node as T];
    return this.showing ? [...this.selection] : [];
  }

  /**
   * The row that a menu or a row action of the page names, from its id. `byPath`: the command acts on the row's
   * paths, not on its place in the tree, so a page that moves a row between places may give it in its new place.
   */
  protected nodeOf(id: string, _byPath = false): T | undefined {
    return this.byId.get(id);
  }

  /** The rows of these ids that there are now. */
  rowsNamed(ids: readonly string[]): T[] {
    this.fresh();
    return ids.flatMap((id) => this.byId.get(id) ?? []);
  }

  /** One row from a command's argument: the clicked row, else the node itself, else the first selected. */
  rowOf(node?: unknown, byPath = false): T | undefined {
    this.fresh();
    const id = rowIdOf(node);
    if (id !== null) return this.nodeOf(id, byPath);
    if (node !== undefined && node !== null && typeof node === 'object') return node as T;
    return this.showing ? this.selection[0] : undefined;
  }

  /** The tree item's id, which every row of these trees has; the label path when one has none. */
  protected idOf(node: T): string {
    const item = this.itemOf(node);
    if (item.id) return item.id;
    const label = typeof item.label === 'string' ? item.label : item.label?.label ?? '';
    const parent = this.source.getParent?.(node);
    return parent !== undefined ? `${this.idOf(parent)}/${label}` : label;
  }

  /**
   * Coalesced: a refresh fires the tree's event for many rows. Not drawn while no page shows (the Commit view
   * closed, another view on top): one draw when it shows, or when a command reads the rows.
   */
  publish(): void {
    if (!this.view?.visible || !this.showing) {
      this.stale = true;
      return;
    }
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      this.draw();
    });
  }

  /** The view shows this page's rows, with the selection they had; or the rows of the page it shares the view with. */
  setShowing(on: boolean): void {
    this.showing = on;
    if (!on) {
      // It is about the rows that go.
      this.questions.close();
      return;
    }
    this.pushSelection = { focus: this.selectedIds[0] ?? null };
    this.draw();
  }

  /** Draws what a change left undrawn while no page showed. */
  protected fresh(): void {
    if (this.stale) this.draw();
  }

  /** Tier 2, which has no page: the message last posted, drawn first if a change is undrawn. */
  get posted(): ToTreePage<R>[] {
    this.fresh();
    return this.last ? [this.last] : [];
  }

  /** A node's tree item, read once per draw. */
  protected itemOf(node: T): vscode.TreeItem {
    if (!this.items) return this.source.getTreeItem(node);
    let item = this.items.get(node);
    if (!item) this.items.set(node, item = this.source.getTreeItem(node));
    return item;
  }

  /** Whether a row is open: as the user left it, else as its tree item says. */
  protected isOpen(node: T, item: vscode.TreeItem = this.itemOf(node)): boolean {
    return this.opened.get(this.idOf(node)) ?? (item.collapsibleState === vscode.TreeItemCollapsibleState.Expanded);
  }

  /** A row as the shared page draws it, from its tree item. Subclasses add their own parts. */
  protected rowFor(node: T, place: { level: number; position: number; siblings: number; expanded: boolean | null }, item: vscode.TreeItem, id: string): R {
    const viewItem = item.contextValue ?? '';
    const label = typeof item.label === 'string' ? item.label : item.label?.label ?? '';
    const description = typeof item.description === 'string' ? item.description : '';
    const tooltip = typeof item.tooltip === 'string' ? item.tooltip
      : item.tooltip ? item.tooltip.value.replace(/`/g, '').replace(/\n\n/g, '\n') : '';
    const themeIcon = item.iconPath instanceof vscode.ThemeIcon ? item.iconPath : undefined;
    const decoration = item.resourceUri ? this.decorationOf(item.resourceUri) : undefined;
    const row: TreeRow = {
      id, ...place, label, description, tooltip,
      name: item.accessibilityInformation?.label ?? [label, description].filter(Boolean).join(', '),
      viewItem,
      icon: themeIcon ? GLYPHS[themeIcon.id] ?? null : null,
      iconColour: themeIcon?.color?.id ?? null,
      labelColour: decoration?.color?.id ?? null,
      highlight: typeof item.label === 'object' && (item.label.highlights?.length ?? 0) > 0,
      choosable: this.choosable(node),
      opens: item.command !== undefined,
    };
    return row as R;
  }

  /** The actions a row with this `viewItem` offers on hover. None, unless a subclass says otherwise. */
  protected actionsFor(_viewItem: string): RowAction[] {
    return [];
  }

  /** In `choose` mode: whether a row can be chosen. Every row, unless a subclass says otherwise. */
  protected choosable(_node: T): boolean {
    return true;
  }

  /** Whether the rows under a closed row are read too (they are, unless reading them asks something of a server). */
  protected readsClosed(_node: T): boolean {
    return true;
  }

  /** A label's colour from a file decoration: a repository row's (REQ-CMT-103); a page's own (REQ-BRN-085's *gone*). */
  protected decorationOf(uri: vscode.Uri): vscode.FileDecoration | undefined {
    return repositoryNames.provideFileDecoration(uri, NO_CANCEL) as vscode.FileDecoration | undefined;
  }

  /** Comes before the page's own empty state: why no repository is read (`RepositoryManager.withheldNotice`). */
  instead: () => EmptyText | null = () => null;

  /** The page's empty state, else null. */
  protected empty(): EmptyText | null {
    return null;
  }

  /** What a subclass adds to the message (the Changes page's icon theme). */
  protected extras(): Partial<ToTreePage<R>> {
    return {};
  }

  /** The message as it goes to the page; `posted` keeps it whole (the Changes page's icons go once). */
  protected wire(message: ToTreePage<R>): unknown {
    return message;
  }

  protected draw(): void {
    this.stale = false;
    this.items = new Map();
    try {
      this.drawRows();
    } finally {
      this.items = null;
    }
  }

  private drawRows(): void {
    const roots = this.source.getChildren();
    const children = (node: T) => this.source.getChildren(node);
    const all: T[] = [];
    const collect = (nodes: readonly T[]) => {
      for (const node of nodes) {
        all.push(node);
        // Closed rows too, so a chosen row stays chosen while its folder is closed; not where reading costs (a Remote).
        if (this.itemOf(node).collapsibleState !== vscode.TreeItemCollapsibleState.None && (this.isOpen(node) || this.readsClosed(node))) collect(children(node));
      }
    };
    collect(roots);
    const ids = new Map(all.map((node) => [node, this.idOf(node)]));
    this.byId = new Map(all.map((node) => [ids.get(node)!, node]));
    const before = this.selectedIds.length;
    this.selectedIds = this.selectedIds.filter((id) => this.byId.has(id));
    const expandable = (node: T) => this.itemOf(node).collapsibleState !== vscode.TreeItemCollapsibleState.None;
    this.drawn = visibleRows(roots, (node) => this.isOpen(node), children, expandable).map(({ node, ...place }) =>
      this.rowFor(node, place, this.itemOf(node), ids.get(node) ?? this.idOf(node)));
    this.emptyState = this.drawn.length === 0 ? this.instead() ?? this.empty() : null;
    // No prototype: a view item named `constructor` or `toString` is not already in it.
    this.actionTable = Object.create(null);
    for (const { viewItem } of this.drawn) {
      if (!(viewItem in this.actionTable)) this.actionTable[viewItem] = this.actionsFor(viewItem);
    }
    const message: ToTreePage<R> = {
      type: 'rows', rows: this.drawn, actions: this.actionTable, empty: this.emptyState, label: this.options.title,
      filtered: this.source.filtered?.() ?? null, mode: this.options.mode,
      ...(this.pushSelection ? { selected: this.selectedIds, focus: this.pushSelection.focus } : {}),
      ...this.extras(),
    };
    this.pushSelection = null;
    this.last = message;
    if (this.showing) void this.view?.webview.postMessage(this.wire(message));
    // A row gone from the tree leaves the selection, as a tree's selection does.
    if (this.selectedIds.length !== before) this.selectionChanged.fire({ selection: this.selection });
  }

  dispose(): void {
    this.questions.gone();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
    this.visibility.dispose();
    this.selectionChanged.dispose();
    this.expanded.dispose();
  }
}
