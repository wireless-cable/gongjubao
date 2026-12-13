import * as vscode from 'vscode';
import { posix } from 'node:path';
import { WORKING, type Revision } from '../core/diff/revision';
import { parseNameStatus } from '../core/log/files';
import { decorate } from '../core/changes/decoration';
import type { TreeNode } from '../core/changes/tree';
import { worktreeDiff, WorktreeHashes } from './worktree-files';
import { OneQueued } from '../core/compare/queue';
import {
  changeRef, close, comparisonId, listingOf, open, rootLabel, rowsOf, widen, type Comparison, type Stack,
} from '../core/compare/stack';

/** A row of the Compare view: a comparison's root, or one of its folders and files. */
export type CompareNode =
  | { readonly kind: 'root'; readonly id: string; readonly comparison: Comparison }
  | { readonly kind: 'row'; readonly id: string; readonly comparison: Comparison; readonly node: TreeNode };

/**
 * What a comparison's file opens: the ref on the left, the working tree on the right (a deleted file: empty). With
 * `worktree` (REQ-DIF-125) the left is that worktree's file on disk, its folder name `label`.
 */
export interface ComparedFile { repositoryRoot: string; path: string; left: Revision; right: Revision; worktree?: { path: string; label: string } }

interface Git {
  text(args: string[], options: { cwd: string }): Promise<string>;
  run(args: string[], options: { cwd: string; onStdout?: (chunk: string) => void }): Promise<{ exitCode: number; stderr: string }>;
}

/**
 * The Compare view's comparisons (REQ-DIF-114, DESIGN §11.6), as a tree source the shared tree page
 * draws: one root per comparison, newest first, its files as a tree or a list (the view's own toggle). Live: `refresh`
 * lists every root again, on the Changes view's refresh. `gongjubao.comparing` is set while one is open, which is
 * what shows the view.
 */
export class Comparisons implements vscode.Disposable {
  private stack: Stack = [];
  private flatten = false;
  private focused: string | undefined;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  /** REQ-DIF-125: each worktree comparison's content hashes, by its id; dropped when it leaves the stack. */
  private readonly hashes = new Map<string, WorktreeHashes>();
  /** A worktree comparison's listing on a refresh: one at a time, at most one more waiting (three cold ones overlapping took three times one). */
  private readonly listing = new OneQueued<Comparison['files']>();

  /** `setComparing` publishes `gongjubao.comparing`, which shows the view. */
  constructor(private readonly git: Git, private readonly setComparing: (on: boolean) => void) {}

  /** The root to reveal after the last change: a comparison opened again is focused, not added twice. */
  get focus(): string | undefined {
    return this.focused;
  }

  get flattened(): boolean {
    return this.flatten;
  }

  get comparisons(): Stack {
    return this.stack;
  }

  /** What a comparison lists, without opening it. */
  list(comparison: Omit<Comparison, 'files'>): Promise<Comparison['files']> {
    if (comparison.worktree !== undefined) {
      const id = comparisonId(comparison);
      const hashes = this.hashes.get(id) ?? new WorktreeHashes();
      this.hashes.set(id, hashes);
      return worktreeDiff(this.git, comparison.root, comparison.worktree, comparison.folder, hashes);
    }
    return this.git.text(listingOf(comparison), { cwd: comparison.root }).then(parseNameStatus);
  }

  private set(next: { stack: Stack; focus: string }): void {
    const was = this.stack.length > 0;
    this.stack = next.stack;
    // A closed or widened worktree comparison's hashes go with it.
    const kept = new Set(this.stack.map(comparisonId));
    for (const id of this.hashes.keys()) if (!kept.has(id)) this.hashes.delete(id);
    this.focused = next.focus;
    if (was !== this.stack.length > 0) this.setComparing(this.stack.length > 0);
    this.changed.fire();
  }

  /**
   * A comparison of `ref` with the working tree (or with `right`), over `folder` (repository-relative) or the
   * repository; `listing` lists the files when that is not the two sides (a commit of the Log).
   */
  async open(root: string, ref: string, options: Pick<Comparison, 'folder' | 'right' | 'listing' | 'worktree'> = {}, files?: Comparison['files']): Promise<Comparison> {
    const { folder, right, listing, worktree } = options;
    const sides = { root, ref, ...(folder ? { folder } : {}), ...(right !== undefined ? { right } : {}), ...(listing ? { listing } : {}),
      ...(worktree !== undefined ? { worktree } : {}) };
    const comparison: Comparison = { ...sides, files: files ?? await this.list(sides) };
    this.set(open(this.stack, comparison));
    return comparison;
  }

  async changeRef(id: string, ref: string): Promise<void> {
    const old = this.find(id);
    // A worktree's root has no ref to change (its menu does not offer it).
    if (!old || old.worktree !== undefined) return;
    const { listing: _listing, ...rest } = old;
    this.set(changeRef(this.stack, id, ref, await this.list({ ...rest, ref })));
  }

  async widen(id: string): Promise<void> {
    const old = this.find(id);
    if (old?.folder === undefined) return;
    const { folder: _folder, ...rest } = old;
    this.set(widen(this.stack, id, await this.list(rest)));
  }

  close(id: string): void {
    this.set({ stack: close(this.stack, id), focus: this.focused ?? '' });
  }

  closeAll(): void {
    this.set({ stack: [], focus: '' });
  }

  setFlatten(flatten: boolean): void {
    this.flatten = flatten;
    this.changed.fire();
  }

  /**
   * Live (DESIGN §11.6): every root listed again, as the Changes view refreshes. A worktree's root (REQ-DIF-125) is
   * listed only when its repository is among `roots`, the repositories this refresh is for; a listing of it that
   * fails (its folder went, a side grew past the limit) keeps what it last listed.
   */
  async refresh(roots?: readonly string[]): Promise<void> {
    if (this.stack.length === 0) return;
    const listed = this.stack;
    const stack = await Promise.all(listed.map(async (each) => {
      if (each.worktree === undefined) return { ...each, files: await this.list(each) };
      if (roots !== undefined && !roots.includes(each.root)) return each;
      return { ...each, files: await this.listing.run(comparisonId(each), () => this.list(each)).catch(() => each.files) };
    }));
    // A root closed or opened while git listed keeps the newer stack.
    if (this.stack !== listed) return;
    // Every refresh cycle lists again (an edit can change a listing and no status letter): redrawn only on a change.
    if (JSON.stringify(stack) === JSON.stringify(listed)) return;
    this.stack = stack;
    this.changed.fire();
  }

  find(id: string): Comparison | undefined {
    return this.stack.find((each) => comparisonId(each) === id);
  }

  getChildren(element?: CompareNode): CompareNode[] {
    if (!element) return this.stack.map((comparison) => ({ kind: 'root', id: comparisonId(comparison), comparison }));
    const nodes = element.kind === 'root' ? rowsOf(element.comparison, this.flatten) : element.node.children;
    return nodes.map((node) => ({ kind: 'row', id: node.id, comparison: element.comparison, node }));
  }

  getTreeItem(element: CompareNode): vscode.TreeItem {
    if (element.kind === 'root') {
      const { label, description } = rootLabel(element.comparison, vscode.l10n.t('Local'), (files) =>
        files === 0 ? vscode.l10n.t('nothing differs') : files === 1 ? vscode.l10n.t('1 file') : vscode.l10n.t('{0} files', files));
      // A root with nothing differing has nothing to open, so no twistie.
      const item = new vscode.TreeItem(label, element.comparison.files.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
      item.id = element.id;
      item.description = description;
      item.tooltip = `${label} · ${description}`;
      // `compareRoot.folder` offers Widen to Repository; both offer Change Ref… and Close. A worktree's root
      // (`compareRoot.worktree[.folder]`) has no Change Ref….
      item.contextValue = `compareRoot${element.comparison.worktree !== undefined ? '.worktree' : ''}${element.comparison.folder ? '.folder' : ''}`;
      return item;
    }
    const { node, comparison } = element;
    const item = new vscode.TreeItem(node.label, node.children.length > 0
      ? (node.folded === undefined ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed)
      : vscode.TreeItemCollapsibleState.None);
    item.id = element.id;
    if (node.kind === 'directory') {
      item.iconPath = vscode.ThemeIcon.Folder;
      item.contextValue = 'compared.directory';
      if (node.folded !== undefined) item.description = `(${node.folded})`;
      return item;
    }
    const entry = node.entry!;
    item.resourceUri = vscode.Uri.joinPath(vscode.Uri.file(comparison.root), entry.path);
    // R with the old name as its description (`← old.ts`, from the new file's folder; the whole path in a list); the
    // status letter is the page's, at the right.
    if (entry.originalPath !== undefined) {
      item.description = `← ${this.flatten ? entry.originalPath : posix.relative(posix.dirname(entry.path), entry.originalPath)}`;
    }
    item.tooltip = `${entry.path} — ${decorate(entry.status).label}${entry.originalPath ? ` (${entry.originalPath})` : ''}`;
    item.contextValue = `compared.file.${entry.status}`;
    item.command = { command: 'gongjubao.openComparedFile', title: vscode.l10n.t('Open Diff'), arguments: [element] };
    return item;
  }

  /** What a file row opens: the ref ↔ the working tree (or the right commit), in the side-by-side diff. */
  fileOf(element: unknown): ComparedFile | undefined {
    const row = element as CompareNode | undefined;
    if (row?.kind !== 'row' || row.node.kind !== 'file') return undefined;
    return { repositoryRoot: row.comparison.root, path: row.node.path, left: { kind: 'commit', rev: row.comparison.ref },
      right: row.comparison.right !== undefined ? { kind: 'commit', rev: row.comparison.right } : WORKING,
      ...(row.comparison.worktree !== undefined ? { worktree: { path: row.comparison.worktree, label: row.comparison.ref } } : {}) };
  }

  dispose(): void {
    this.changed.dispose();
  }
}
