import * as vscode from 'vscode';
import type { TreeNode } from '../core/changes/tree';
import { decorate } from '../core/changes/decoration';
import {
  inlineActionsFor, operationIcon, dividers, isFromPage, isPartlyStaged, INLINE_ACTIONS, emptyState, IconsSent, type FromPage, type PageRow, type ToPage,
} from '../core/changes/rows';
import type { EmptyText, RowAction } from '../core/tree-page';
import { localise } from '../l10n';
import { read } from '../settings';
import { incomingSideOf } from '../core/conflicts/merge-session';
import { sideNames } from '../core/conflicts/header';
import { TreePage } from './tree-page';
import { rootTracking } from '../core/changes/roots';
import type { ChangesView } from './changes';
import type { FileIcons } from './file-icons';

/**
 * The Changes view as a webview (REQ-CMT-090…092), on the tree page it shares with Branches and
 * Worktrees.
 *
 * The rows are still `ChangesView`'s tree: this draws `getChildren` and `getTreeItem` as a page, so the words,
 * the context values, the click commands and the marks are the tree's own, and everything that read the tree
 * (tier 2, the merge editor's next conflict, the comparisons) reads it unchanged. Its own parts: the
 * status letters, the Staged band, the row actions, the user's file icon theme and the welcome text.
 */
export class ChangesPage extends TreePage<TreeNode, PageRow> {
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
    /** REQ-CMT-093: the user's file icon theme; without it the page draws its own glyphs. */
    private readonly icons?: FileIcons,
  ) {
    super(extensionUri, changes, { viewId: ChangesPage.viewId, page: 'changes', script: 'changes', title: vscode.l10n.t('Changes'), mode: 'select' });
    if (icons) this.subscriptions.push(icons.onDidChange(() => this.publish()));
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
    if (message.type === 'ready') this.iconsSent.reset();
    if (message.type !== 'toggle') return super.receive(message);
    this.fresh();
    const node = this.byId.get(message.id);
    if (!node || this.changes.markOf(node) === null) return;
    await this.changes.onDidChangeCheckbox([[node, message.checked ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked]]);
  }

  protected override idOf(node: TreeNode): string {
    return node.id;
  }

  /** REQ-CMT-093: a file's or folder's icon from the theme, by its own name (a collapsed chain by its last folder). */
  private themeIconOf(node: TreeNode, expanded: boolean | null): string | null {
    if (!this.icons || node.entry?.submodule) return null;
    if (node.kind !== 'file' && node.kind !== 'directory') return null;
    const name = node.path.split('/').filter(Boolean).pop() ?? node.label;
    // Once per name in a draw: 5 000 files share a few dozen names' worth of theme lookups.
    const key = `${node.kind}\0${name}\0${expanded === true}`;
    const cache = this.iconIds ??= new Map();
    if (cache.has(key)) return cache.get(key)!;
    const id = node.kind === 'file' ? this.icons.idFor({ kind: 'file', name }) : this.icons.idFor({ kind: 'folder', name, expanded: expanded === true });
    cache.set(key, id);
    return id;
  }

  protected override rowFor(node: TreeNode, place: { level: number; position: number; siblings: number; expanded: boolean | null }, item: vscode.TreeItem, id: string): PageRow {
    const row = super.rowFor(node, place, item, id);
    const decoration = node.kind === 'file' && node.entry ? decorate(node.entry.status) : null;
    const parts = this.rootParts(node);
    // An operation header's or action row's repository is read first, as it is drawn first (`prefix`).
    const words = [parts.prefix ? this.changes.repositoryOf(node)?.identity.label ?? '' : '', row.label, decoration?.label ?? '', isPartlyStaged(node) ? vscode.l10n.t('partly staged') : '', row.description].filter(Boolean);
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
  /** What the page holds of the theme's icons. */
  private readonly iconsSent = new IconsSent();
  /** The theme's icon ids by kind, name and openness, for one draw. */
  private iconIds: Map<string, string | null> | undefined;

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
    this.iconIds = undefined;
    super.draw();
  }

  /** REQ-CMT-091: the line above the first top-level row after Staged; then the theme's icons the rows name. */
  protected override extras(): Partial<ToPage> {
    dividers(this.drawn).forEach((divider, index) => { this.drawn[index]!.divider = divider; });
    const used = new Set(this.drawn.flatMap((row) => (row.themeIcon ? [row.themeIcon] : [])));
    return { icons: this.icons?.definitions(used) ?? {}, fontFaces: used.size > 0 ? this.icons?.fontFaces ?? '' : '' };
  }

  protected override wire(message: ToPage): unknown {
    return { ...message, ...this.iconsSent.take(message.icons, message.fontFaces, this.icons?.current ?? null) };
  }

  protected override empty(): EmptyText {
    const { scanning, hasRepository } = this.scanState();
    const empty = emptyState(scanning, hasRepository, this.changes.hiddenByFilter);
    return { text: localise(empty.text), links: empty.links.map((link) => ({ label: localise(link.label), command: link.command })) };
  }
}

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
