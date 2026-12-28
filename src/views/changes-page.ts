import * as vscode from 'vscode';
import { fileId, SECTION_LABELS, SECTION_ORDER, type SectionId, type TreeNode } from '../core/changes/tree';
import { decorate } from '../core/changes/decoration';
import {
  inlineActionsFor, operationIcon, dividers, isFromPage, isPartlyStaged, INLINE_ACTIONS, emptyState, IconsSent, type ChangesTab, type FromPage, type PageRow, type PageTexts, type ToPage, type ToTabs,
} from '../core/changes/rows';
import type { EmptyText, FromTreePage, RowAction } from '../core/tree-page';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';
import { read } from '../settings';
import { incomingSideOf } from '../core/conflicts/merge-session';
import { sideNames } from '../core/conflicts/header';
import type { PageQuestions } from '../notify/question';
import { TreePage, type TreePageOptions, type TreeSource } from './tree-page';
import type { StashesView, StashNode } from './stashes';
import { rootTracking } from '../core/changes/roots';
import type { ChangesView } from './changes';
import type { FileIcons } from './file-icons';

/**
 * What the two pages of the Changes view share, its tabs Changes and Stashes: the file icon theme, whose icons the page
 * is sent once (`IconsSent`), whichever of the two names them.
 */
export abstract class ThemedPage<T> extends TreePage<T, PageRow> {
  /** The theme's icon ids by kind, name and openness, for one draw. */
  private iconIds = new Map<string, string | null>();

  constructor(
    extensionUri: vscode.Uri, source: TreeSource<T>, options: TreePageOptions,
    /** REQ-CMT-093: the user's file icon theme; without it the page draws its own glyphs. */
    protected readonly icons: FileIcons | undefined,
    /** What the page holds of the theme's icons. */
    protected readonly iconsSent: IconsSent,
  ) {
    super(extensionUri, source, options);
    if (icons) this.subscriptions.push(icons.onDidChange(() => this.publish()));
  }

  /** REQ-CMT-093: a file's or folder's icon from the theme, by its own name. */
  protected themeIcon(kind: 'file' | 'folder', name: string, expanded: boolean): string | null {
    if (!this.icons) return null;
    // Once per name in a draw: 5 000 files share a few dozen names' worth of theme lookups.
    const key = `${kind}\0${name}\0${expanded}`;
    if (this.iconIds.has(key)) return this.iconIds.get(key)!;
    const id = kind === 'file' ? this.icons.idFor({ kind, name }) : this.icons.idFor({ kind, name, expanded });
    this.iconIds.set(key, id);
    return id;
  }

  protected override draw(): void {
    this.iconIds = new Map();
    super.draw();
  }

  protected override extras(): Partial<ToPage> {
    const used = new Set(this.drawn.flatMap((row) => (row.themeIcon ? [row.themeIcon] : [])));
    return { icons: this.icons?.definitions(used) ?? {}, fontFaces: used.size > 0 ? this.icons?.fontFaces ?? '' : '' };
  }

  protected override wire(message: ToPage): unknown {
    return { ...message, ...this.iconsSent.take(message.icons, message.fontFaces, this.icons?.current ?? null) };
  }
}

/**
 * The Changes view as a webview (REQ-CMT-090…092), on the tree page it shares with Branches and
 * Worktrees.
 *
 * The rows are still `ChangesView`'s tree: this draws `getChildren` and `getTreeItem` as a page, so the words,
 * the context values, the click commands and the marks are the tree's own, and everything that read the tree
 * (tier 2, the merge editor's next conflict, the comparisons) reads it unchanged. Its own parts: the
 * status letters, the Staged band, the row actions, the user's file icon theme and the welcome text.
 */
export class ChangesPage extends ThemedPage<TreeNode> {
  static readonly viewId = 'gongjubao.changes';
  override get posted(): ToPage[] {
    return super.posted as ToPage[];
  }

  constructor(
    extensionUri: vscode.Uri,
    private readonly changes: ChangesView,
    /** Whether a scan runs and whether a repository is open, for the empty page (the tree's `viewsWelcome`). */
    private readonly scanState: () => { scanning: boolean; hasRepository: boolean },
    private readonly keyLabel: (command: string) => string | undefined = () => undefined,
    icons?: FileIcons,
    /** REQ-SHV-009: the Stashes tab's source. */
    stashes?: StashesView,
  ) {
    super(extensionUri, changes, { viewId: ChangesPage.viewId, page: 'changes', script: 'changes', title: vscode.l10n.t('Changes'), mode: 'select', texts: pageTexts() }, icons, new IconsSent());
    this.stashes = stashes && new StashesPage(extensionUri, stashes, icons, this.iconsSent, changes, this.questions);
    this.stashes?.setShowing(false);
    if (this.stashes) this.stashes.instead = () => this.instead();
    this.subscriptions.push(this.tabChanged, changes.onDidChangeTreeData(() => this.postTabs()), ...(this.stashes ? [this.stashes] : []),
      ...(stashes ? [stashes.onDidChangeTreeData(() => this.postTabs())] : []));
  }

  /** REQ-SHV-009: the Stashes tab, which shows its rows in this page's view. */
  readonly stashes: StashesPage | undefined;
  private tab: ChangesTab = 'changes';
  private readonly tabChanged = new vscode.EventEmitter<ChangesTab>();
  readonly onDidChangeTab = this.tabChanged.event;
  private tabsPosted = '';

  showTab(tab: ChangesTab): void {
    if (tab === this.tab || !this.stashes) return;
    this.tab = tab;
    this.tabChanged.fire(tab);
    this.postTabs();
    const [open, closed] = tab === 'stashes' ? [this.stashes, this] : [this, this.stashes];
    closed.setShowing(false);
    open.setShowing(true);
  }

  /** Tier 2, which has no page: the tabs as last sent. */
  get tabs(): ToTabs {
    return { type: 'tabs', open: this.scanState().hasRepository && this.stashes ? this.tab : null, changes: this.changes.count, stashes: this.stashes?.count ?? 0 };
  }

  /** The tabs and their counts, when they changed. */
  private postTabs(): void {
    // The last repository closed: the page that says so is the Changes tab's.
    if (!this.scanState().hasRepository) this.showTab('changes');
    const { tabs } = this;
    const key = JSON.stringify(tabs);
    if (key === this.tabsPosted || !this.view?.visible) return;
    this.tabsPosted = key;
    void this.view.webview.postMessage(tabs);
  }

  override resolveWebviewView(view: vscode.WebviewView): void {
    super.resolveWebviewView(view);
    this.stashes?.attach(view);
  }

  /** REQ-CMT-082: *3 hidden*, as the tree's description said it. */
  setDescription(text: string): void {
    this.description = text;
  }

  protected override accepts(raw: unknown): boolean {
    return isFromPage(raw);
  }

  override async receive(message: FromPage): Promise<void> {
    // A reloaded page holds no icons.
    if (message.type === 'ready') {
      this.iconsSent.reset();
      this.sendFilter = true;
      this.tabsPosted = '';
      this.postTabs();
    }
    if (message.type === 'tab') {
      this.showTab(message.tab);
      return;
    }
    if (this.tab === 'stashes' && this.stashes) {
      // The box and the file filter belong to Changes: a message that crossed a switch is dropped.
      if (message.type !== 'toggle' && message.type !== 'filter') await this.stashes.receive(message);
      return;
    }
    if (message.type === 'filter') {
      this.focusFilter = false;
      this.changes.setPathFilter(message.text);
      return;
    }
    if (message.type !== 'toggle') return super.receive(message);
    this.fresh();
    const node = this.nodeOf(message.id, true);
    if (!node || this.changes.markOf(node) === null) return;
    await this.changes.onDidChangeCheckbox([[node, message.checked ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked]], this);
  }

  /**
   * A file's row also when a refresh moved the file to another section after the page drew it, as a menu opened
   * before the refresh names it. Only for a command that acts by path (`byPath`): what Rollback, Delete or a conflict
   * command does depends on the section, so they get no row, and a message says why.
   */
  protected override nodeOf(id: string, byPath = false): TreeNode | undefined {
    const node = this.byId.get(id);
    if (node !== undefined) return node;
    const moved = this.moved(id);
    if (moved === undefined || byPath) return moved;
    const section = moved.id.slice(0, moved.id.indexOf(':')) as SectionId;
    void safeWindow.showInformationMessage(vscode.l10n.t('{0} moved to {1}; nothing was done.', moved.label, SECTION_LABELS[section] ?? section));
    return undefined;
  }

  /** The row of a file that went to another section after the page drew the row `id`: a key pressed two times quickly names the old one. */
  private moved(id: string): TreeNode | undefined {
    const path = id.slice(id.indexOf(':') + 1);
    return SECTION_ORDER.filter((section) => section !== 'conflicts' && section !== 'ignored').map((section) => this.byId.get(fileId(section, path))).find((node) => node?.kind === 'file');
  }

  /** The next message names the filter's text: the host changed it, or the page is new. */
  private sendFilter = false;
  /** The field is to take the focus, until the page has answered: a message sent before its script runs is lost. */
  private focusFilter = false;

  /** REQ-CMT-106: opens the file filter's field, or goes back to it. */
  openFilter(): void {
    this.showTab('changes');
    this.focusFilter = true;
    if (this.changes.pathFilterText === null) this.changes.setPathFilter('');
    this.publish();
  }

  /** REQ-CMT-106: shows every file again and closes the field. */
  clearFilter(): void {
    this.focusFilter = false;
    this.sendFilter = true;
    this.changes.setPathFilter(null);
    this.publish();
  }

  protected override idOf(node: TreeNode): string {
    return node.id;
  }

  /** REQ-CMT-093: a file's or folder's icon from the theme, by its own name (a collapsed chain by its last folder). */
  private themeIconOf(node: TreeNode, expanded: boolean | null): string | null {
    if (node.entry?.submodule || (node.kind !== 'file' && node.kind !== 'directory')) return null;
    return this.themeIcon(node.kind === 'file' ? 'file' : 'folder', node.path.split('/').filter(Boolean).pop() ?? node.label, expanded === true);
  }

  protected override rowFor(node: TreeNode, place: { level: number; position: number; siblings: number; expanded: boolean | null }, item: vscode.TreeItem, id: string): PageRow {
    const row = super.rowFor(node, place, item, id);
    const decoration = node.kind === 'file' && node.entry ? decorate(node.entry.status) : null;
    const parts = this.rootParts(node);
    const incoming = this.changes.takesIncoming(node);
    // An operation header's or action row's repository is read first, as it is drawn first (`prefix`).
    const words = [parts.prefix ? this.changes.repositoryOf(node)?.identity.label ?? '' : '', row.label, decoration?.label ?? '', isPartlyStaged(node) ? vscode.l10n.t('partly staged') : '', incoming ? vscode.l10n.t('always takes incoming') : '', row.description].filter(Boolean);
    return {
      // REQ-CMT-102: a root's name is its own words (`rootSpoken`).
      ...row, kind: node.kind, name: node.kind === 'repository' ? row.name : words.join(', '), mark: this.changes.markOf(node),
      // REQ-CMT-103: a root's icon is coloured by the page, from its slot.
      ...(node.kind === 'repository' ? { iconColour: null } : {}),
      icon: node.kind === 'file' ? (node.entry?.submodule ? 'submodule' : 'file') : node.kind === 'directory' ? 'folder' : node.kind === 'repository' ? row.icon
        : node.kind === 'action' ? (node.action === 'continue' ? 'play' : 'merged') : node.kind === 'operation' ? operationIcon(node.rewrite) : null,
      themeIcon: this.themeIconOf(node, place.expanded),
      status: decoration ? { badge: decoration.badge, colour: decoration.colour, label: decoration.label } : null,
      staged: node.section === 'staged', divider: false, partial: isPartlyStaged(node),
      // Which of the two entries the menu has (REQ-CMT-110).
      incoming: incoming === true, ...(incoming === null ? {} : { context: { incoming: incoming ? 'on' : 'off' } }),
      ...parts,
    };
  }

  /**
   * REQ-CMT-102, REQ-CMT-105: a root's slot, *↓ ↑* and count; which rows pin (a root; in B, a section). In B, with more
   * than one repository, an operation header or action row above the sections: its repository's name before the
   * label and its slot, for the colour and the bar (under a root in A, it has the root's).
   */
  private rootParts(node: TreeNode): Pick<PageRow, 'slot' | 'tracking' | 'count' | 'pin' | 'prefix'> {
    const repository = this.changes.repositoryOf(node);
    const pin = node.kind === 'repository' || (node.kind === 'section' && this.sectionsFirst);
    const none = { slot: null, tracking: null, count: null, pin, prefix: null };
    if (!repository) return none;
    if (node.kind !== 'repository') {
      return this.sectionsFirst && this.changes.namesRepositories
        ? { ...none, slot: repository.identity.slot, prefix: vscode.l10n.t('{0}:', repository.identity.label) } : none;
    }
    return { ...none, slot: repository.identity.slot, tracking: rootTracking(this.changes.rootState(repository)) || null, count: node.count ?? null };
  }

  /** The layout, read once a draw rather than once a row. */
  private sectionsFirst = true;
  private titles: Map<string, string> | undefined;

  protected override actionsFor(viewItem: string): RowAction[] {
    const titles = this.titles ??= new Map(INLINE_ACTIONS.map(({ command }) => {
      const key = this.keyLabel(command);
      const title = TITLES[command] ?? command;
      return [command, key ? `${title} (${key})` : title];
    }));
    const incoming = incomingSideOf(read<string>('merge.incomingSide'));
    // REQ-CNF-004: Accept names the ref and commit it takes, while one repository is in an operation (the titles go
    // once a message, by view item, so two repositories' sides cannot both be named).
    const header = this.changes.onlyHeader;
    const sides = header ? sideNames(header) : undefined;
    const named = (command: string, title: string) => !sides ? title
      : command === 'gongjubao.acceptYours' ? vscode.l10n.t('Accept Yours ({0})', sides.yours)
        : command === 'gongjubao.acceptTheirs' ? vscode.l10n.t('Accept Theirs ({0})', sides.theirs) : title;
    return inlineActionsFor(viewItem, incoming).map((action) => ({
      ...action, title: named(action.command, titles.get(action.command) ?? action.command),
      ...(action.command === 'gongjubao.abortOperation' ? { text: vscode.l10n.t('Abort') } : {}),
    }));
  }

  protected override draw(): void {
    this.sectionsFirst = this.changes.layout === 'sections';
    this.titles = undefined;
    super.draw();
  }

  /** REQ-CMT-091: the line above the first top-level row after Staged; then the theme's icons the rows name. */
  protected override extras(): Partial<ToPage> {
    dividers(this.drawn).forEach((divider, index) => { this.drawn[index]!.divider = divider; });
    const filter = this.sendFilter || this.focusFilter ? { filter: this.changes.pathFilterText } : {};
    this.sendFilter = false;
    return {
      ...super.extras(),
      ...filter, ...(this.focusFilter ? { focusFilter: true as const } : {}),
    };
  }

  protected override empty(): EmptyText {
    const { scanning, hasRepository } = this.scanState();
    const unread = this.changes.shownRepositories.find((repository) => repository.stalled);
    const empty = emptyState(scanning, hasRepository, this.changes.hiddenByFilter, this.changes.filtersPaths,
      unread && { label: unread.identity.label, why: unread.stalled! });
    return { text: localise(empty.text), links: empty.links.map((link) => ({ label: localise(link.label), command: link.command })) };
  }
}

/** The Stashes tab of the Changes view (REQ-SHV-009), on the view of `ChangesPage`, which hands it the page's messages. */
export class StashesPage extends ThemedPage<StashNode> {
  constructor(extensionUri: vscode.Uri, private readonly stashes: StashesView, icons: FileIcons | undefined, iconsSent: IconsSent, private readonly changes: Pick<ChangesView, 'narrowed' | 'onDidChangeTreeData'>, questions: PageQuestions) {
    super(extensionUri, stashes, { viewId: ChangesPage.viewId, page: 'changes', script: 'changes', title: vscode.l10n.t('Stashes'), mode: 'select' }, icons, iconsSent);
    this.questions = questions;
    let filtered = changes.narrowed;
    this.subscriptions.push(this.onDidExpandElement(({ element }) => stashes.readAgain(element)), changes.onDidChangeTreeData(() => {
      // The empty page names Stash All as the title bar does.
      if (filtered === changes.narrowed) return;
      filtered = changes.narrowed;
      this.publish();
    }));
  }

  attach(view: vscode.WebviewView): void {
    this.view = view;
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
    });
  }

  get count(): number {
    return this.stashes.count;
  }

  /** A click or Enter on a stash or a repository opens or closes it; on a file, the comparison. */
  override async receive(message: FromTreePage): Promise<void> {
    if (message.type === 'open') {
      this.fresh();
      const node = this.byId.get(message.id);
      if (node?.kind === 'root' || node?.kind === 'stash') return super.receive({ type: 'expand', id: message.id, open: !this.isOpen(node) });
    }
    return super.receive(message);
  }

  /** The files of a stash are read when it is opened. */
  protected override readsClosed(node: StashNode): boolean {
    return node.kind === 'root';
  }

  protected override actionsFor(viewItem: string): RowAction[] {
    if (viewItem.startsWith('stashFile')) return [{ command: 'gongjubao.applyStashedFiles', icon: 'stash-apply', title: vscode.l10n.t('Apply File') }];
    if (viewItem !== 'stash') return [];
    return [
      { command: 'gongjubao.applyStash', icon: 'stash-apply', title: vscode.l10n.t('Apply Stash') },
      { command: 'gongjubao.popStash', icon: 'stash-pop', title: vscode.l10n.t('Pop Stash') },
      { command: 'gongjubao.dropStash', icon: 'trash', title: vscode.l10n.t('Drop Stash…') },
    ];
  }

  protected override rowFor(node: StashNode, place: { level: number; position: number; siblings: number; expanded: boolean | null }, item: vscode.TreeItem, id: string): PageRow {
    const row: PageRow = {
      ...super.rowFor(node, place, item, id), mark: null, partial: false, incoming: false, themeIcon: null, status: null, staged: false, divider: false,
      slot: null, prefix: null, tracking: null, count: null, pin: false,
    };
    if (node.kind === 'root') return { ...row, kind: 'repository', slot: node.repository.identity.slot, count: this.stashes.stashCount(node.repository), pin: true };
    if (node.kind === 'stash') {
      const age = this.stashes.age(node.entry);
      return { ...row, kind: 'stash', icon: 'archive', age, name: [row.name, age].filter(Boolean).join(', ') };
    }
    if (node.kind === 'unread') return { ...row, kind: 'action' };
    const { file } = node;
    const status = decorate(file.status);
    const tags = [
      ...(file.staged ? [{ text: vscode.l10n.t('staged'), colour: 'gitDecoration.addedResourceForeground' }] : []),
      ...(file.untracked ? [{ text: vscode.l10n.t('unversioned'), colour: 'gitDecoration.untrackedResourceForeground' }] : []),
    ];
    return {
      ...row, kind: 'file', icon: 'file', themeIcon: this.themeIcon('file', row.label, false), tags,
      name: [row.label, status.label, file.staged ? tags[0]!.text : '', row.description].filter(Boolean).join(', '),
      status: { badge: status.badge, colour: status.colour, label: status.label },
    };
  }

  protected override empty(): EmptyText {
    const { narrowed } = this.changes;
    return {
      text: vscode.l10n.t('There are no stashes.'),
      detail: narrowed ? vscode.l10n.t('Stash All (Filtered)… sets the files that the filter shows aside and shows them here.')
        : vscode.l10n.t('Stash All… sets your changes aside and shows them here.'),
      links: [narrowed ? { label: vscode.l10n.t('Stash All (Filtered)…'), command: 'gongjubao.stashAllFiltered' }
        : { label: vscode.l10n.t('Stash All…'), command: 'gongjubao.stashAll' }],
    };
  }
}

/**
 * The words that the page's own script draws: the tabs and the bar below the rows (REQ-SHV-009, REQ-SHV-011), the file filter
 * (REQ-CMT-106), and the sign of Always Take Incoming (REQ-CMT-110). `selected` is a pattern: the page counts.
 */
const pageTexts = (): Record<keyof PageTexts, string> => ({
  changes: vscode.l10n.t('Changes'), stashes: vscode.l10n.t('Stashes'), tabs: vscode.l10n.t('Changes and stashes'),
  bar: vscode.l10n.t('Selected files'), selected: vscode.l10n.t('{0} {0,choice,1#file|2#files} selected'),
  applyFile: vscode.l10n.t('Apply File'), applyFiles: vscode.l10n.t('Apply Selected Files'),
  incoming: vscode.l10n.t('Always Take Incoming: when an update, pull, merge or rebase conflicts with your uncommitted changes, the incoming version replaces yours. A copy of yours is kept for 30 days.'),
  filter: vscode.l10n.t('Filter files, e.g. *.groovy'),
  filterHint: vscode.l10n.t('A pattern such as *.groovy or src/**, or a part of the path. A comma separates several.'),
  filterLabel: vscode.l10n.t('Filter files by pattern or part of the path'),
  clear: vscode.l10n.t('Clear Filter'),
  clearHint: vscode.l10n.t('Clear Filter (Escape)'),
});

/** The row actions' titles, as their commands are titled in the manifest. */
const TITLES: Record<string, string> = {
  'gongjubao.showLocalVersion': vscode.l10n.t('Open File'),
  'gongjubao.rollback': vscode.l10n.t('Rollback'),
  'gongjubao.deleteUntracked': vscode.l10n.t('Delete…'),
  'gongjubao.stashRow': vscode.l10n.t('Stash…'),
  'gongjubao.stage': vscode.l10n.t('Stage'),
  'gongjubao.unstage': vscode.l10n.t('Unstage'),
  'gongjubao.openMergeEditor': vscode.l10n.t('Open in Merge View'),
  'gongjubao.acceptYours': vscode.l10n.t('Accept Yours'),
  'gongjubao.acceptTheirs': vscode.l10n.t('Accept Theirs'),
  'gongjubao.keepModified': vscode.l10n.t('Keep Modified'),
  'gongjubao.keepDeleted': vscode.l10n.t('Keep Deleted'),
  'gongjubao.abortOperation': vscode.l10n.t('Abort…'),
};
