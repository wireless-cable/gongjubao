import * as vscode from 'vscode';
import { blameTextElement } from '../blame/toggle-text';
import { findHistoryElement, receiveFindHistory } from './find-history';
import { receiveOpenLink } from './open-link';
import { gitReason } from '../core/git/delimited';
import { MessageLog } from '../diagnostics';
import { existsSync } from 'node:fs';
import { documents, liveDocument, localText, reloaded, saveAsVsCode, sizeOnDisk } from './local-files';
import { join, relative } from 'node:path';
import { containedOnDisk } from '../git/working-tree';
import { createNonce, webviewDocument, scriptPayload, inlineScript } from '../core/log/csp';
import { diffTitle, diffTooltip, HEAD, INDEX, WORKING, type Revision } from '../core/diff/revision';
import { twoWayData, joinLines, textProblem, paneHeading, overLimit, type PaneRole, type StageData, type StageMode, type TwoWayData } from '../core/diff/two-way';
import { splitLines } from '../core/diff/three-way-view';
import { boxState, stageBlocks } from '../core/diff/stage-boxes';
import { filesFrom, keepOrder, type WalkFile } from '../core/changes/walk';
import { chatAttachArgs, chatRange, workingLines, type PaneSelection } from '../core/diff/chat';
import { localise } from '../l10n';
import { DiffProvider, nativeKey } from './content';
import { refuseWhenUntrusted } from '../git/operations';
import { keepBlob, keepCopy } from '../conflicts/operations';
import type { RepositoryManager } from '../repository/manager';
import type { TokenAnswer, TokenService } from '../theme/tokens';
import { safeWindow } from '../notify/messages';
import { read as setting } from '../settings';
import { showCommitFromPage } from '../blame/revision-blame';
import { onDidChangeBlameOptions } from '../blame/ignore-revs';
import { comparisonBlame, documentBlame, TabBlame, type ColumnBlame } from './side-by-side-blame';
import type { WordWrap, WrapTab } from './word-wrap';
import type { EditorKeys } from './editor-keys';
import type { CommentTokens } from '../core/commands/keys';
import type { Wrap } from '../core/diff/word-wrap';
import { pageFile } from '../page-files';
import { writeTextElement, writeWord } from './write-text';
import { WriteGuard, type WriteState } from '../core/diff/write-guard';
import type { Lock } from '../core/git/queue';

/** What the page sends: edits are its own until saved; the index changes at once, through git. */
/** The actions a key reaches in the page; each is `gongjubao.diffView.<action>`. */
export const SIDE_BY_SIDE_KEYS = ['previousChange', 'nextChange', 'copyToLeft', 'copyToRight', 'applyAllFromLeft', 'applyAllFromRight', 'showLineCommit'] as const;
export type SideBySideKey = typeof SIDE_BY_SIDE_KEYS[number];

type FromSideBySide =
  | { kind: 'ready' }
  | { kind: 'save'; text: string; revision?: unknown }
  | { kind: 'setIndex'; text: string }
  | { kind: 'dirty'; dirty: boolean }
  | { kind: 'diffAnyway' }
  /** Ctrl+click on a link in a column's text; `receiveOpenLink` checks the address. */
  | { kind: 'openLink'; url: unknown }
  /** REQ-DIF-104: the page's answer to a switch, its unsaved working column (null when saved) and first visible line. */
  | { kind: 'handover'; text: unknown; line: unknown }
  /** REQ-DIF-121: the page's answer to Open File, the first visible line of its working-tree column (1-based). */
  | { kind: 'openFile'; line: unknown }
  /** REQ-BLM-030: the page's Blame toggle, and a click on an annotation (its commit). */
  | { kind: 'blame'; show: unknown }
  | { kind: 'showCommit'; commit: unknown }
  /** The syntax colours of lines `[from, to)` of a column, for the comparison `generation`. */
  | { kind: 'requestTokens'; pane: unknown; from: unknown; to: unknown; generation: unknown }
  /** REQ-DIF-103: the index text the boxes ask for (null: nothing pending), and the moment to write it. */
  | { kind: 'stagePending'; text: unknown; remove: unknown }
  | { kind: 'stageNow' }
  /** REQ-DIF-122: the staging view's toggle, true for only the changes not staged yet. */
  | { kind: 'stageMode'; unstaged: unknown }
  /** REQ-DIF-106: the selection's lines in a column (0-based, both ends included), and the toolbar's chat button. */
  | { kind: 'selection'; pane: unknown; from: unknown; to: unknown }
  | { kind: 'addToChat' }
  /** REQ-DIF-127: past the last or first change, the next or previous file; `stage` for Space, which looks for what is not staged. */
  | { kind: 'walk'; direction: unknown; stage: unknown; pane: unknown };

/** Both sides as read: their texts, or too large to read, or not text (the words say so). */
type Sides = { readonly texts: [string, string] } | { readonly large: TwoWayData } | { readonly problem: string | null };

/** REQ-DIF-127: where the next file opens in the page. */
interface Place { readonly pane: 0 | 1; readonly at: 'first' | 'last' | 'unstaged' }
/** What a step along the list ended with when no other file opened; `drop`: the keys pressed meanwhile are dropped. */
interface Stayed { readonly text: string; readonly drop?: true }

interface Comparison {
  readonly repositoryRoot: string;
  readonly path: string;
  readonly leftPath: string;
  readonly left: Revision;
  readonly right: Revision;
  /** REQ-DIF-103: HEAD ↔ working tree from the Commit view, staged by checkbox. */
  readonly stage?: boolean;
  /** REQ-DIF-127: from a row of the Changes view, whose files it goes through. */
  readonly list?: boolean;
  /** The working-tree line (0-based) to open at instead of the first change. */
  readonly line?: number;
}

/**
 * What is on screen, however it was asked for: two revisions of a repository's file, or any two
 * documents another part of VS Code compared (REQ-DIF-090).
 */
interface Shown {
  readonly title: string;
  /** Both texts, read now. */
  read(): Promise<[string, string]>;
  /** Both sizes in bytes, found without reading either; `null` where it cannot be known. */
  sizes(): Promise<readonly [number | null, number | null]>;
  /** The page's data for those texts. */
  data(texts: [string, string]): TwoWayData;
  /** The file Save writes, if a column is the working tree; its absolute path. */
  readonly workingFile: string | null;
  /** The repository that file is in, when it is a repository's — the write is checked against it. */
  readonly workingRoot: string | null;
  /** Which column that is. */
  readonly workingSide: 0 | 1 | null;
  /** Set when this is a file's HEAD ↔ Staged comparison, which follows the file (REQ-DIF-092). */
  readonly staged?: { readonly root: string; readonly path: string } | undefined;
  /** The index an arrow writes, if a column is git's index. */
  readonly index: { readonly root: string; readonly path: string } | null;
  /** The document behind each column, which the tokeniser colours (its language, its text). */
  readonly uris: readonly [vscode.Uri, vscode.Uri];
  /** The file on disk this comparison is about, for the History section to follow (REQ-HIS-022). */
  readonly file: vscode.Uri | undefined;
  /** REQ-BLM-030: what each column blames, in which repository, at which path. */
  readonly blame: readonly [ColumnBlame, ColumnBlame];
  /** REQ-DIF-103: the file whose index entry the boxes write, and what the page draws them from. */
  readonly stage?: { readonly root: string; readonly path: string; data(): Promise<StageData> } | undefined;
  /** REQ-DIF-122: the staging view as asked for, in either mode; its toggle shows it again in the other. */
  readonly asked?: Comparison | undefined;
}

const roleOf = (revision: Revision): PaneRole =>
  revision.kind === 'commit' ? 'commit' : revision.kind;

/**
 * The side-by-side two-column comparison (REQ-DIF-070…076, REQ-DIF-090), in one reused editor tab.
 *
 * The page aligns, draws and edits with the same pure code the tests use; this side reads the
 * versions, writes the working tree on Save, and writes the index through git — `hash-object`
 * and `update-index --cacheinfo`, so the index holds exactly the text the action produced
 * (REQ-DIF-073), with the file's mode kept.
 */
export class SideBySideDiff implements vscode.Disposable, WrapTab {
  private panel: vscode.WebviewPanel | undefined;
  private current: Shown | undefined;
  /** The working tree's text as last read, so a save keeps its line endings. */
  private workingText = '';
  /** The number of the texts last sent to the page; a save names the one it was built on. */
  private sent = 0;
  get revision(): number {
    return this.sent;
  }
  private dirty = false;
  /** The notice on screen, when the comparison was over `diffEditor.maxFileSize` and was not read. */
  private large: TwoWayData | undefined;
  private get oversized(): boolean {
    return this.large !== undefined;
  }
  private watcher: vscode.Disposable | undefined;
  /** Told what the tab now shows: a file's HEAD ↔ Staged comparison, or something else (undefined). */
  onShow: ((staged: { root: string; path: string } | undefined) => void) | undefined;
  /** REQ-DIF-127: told which file a step along the Changes list shows, for its row to follow. */
  onWalk: ((root: string, path: string) => void) | undefined;
  /** Told when the tab is closed. */
  onClose: (() => void) | undefined;
  /** For tier 2: how a save opens the file's document (shared by the merge view's save). */
  readonly documents = documents;
  /** REQ-DIF-121: told, at each draw, whether a column is a working-tree file that exists (Open File's `when`). */
  onWorkingFile: ((exists: boolean) => void) | undefined;
  /** The two texts on screen; read by a tier-2 test, which cannot see the page. */
  texts: readonly string[] = [];
  /** Told when the tab comes into view, which is when a waiting swap can happen (REQ-DIF-092). */
  onVisible: (() => void) | undefined;
  /** REQ-HIS-022: fired when the tab comes to the front or shows another file, so History can follow it. */
  private readonly fileShown = new vscode.EventEmitter<void>();
  readonly onDidShowFile = this.fileShown.event;
  /** The file the tab is about while it is the active editor; undefined otherwise. */
  get activeFile(): vscode.Uri | undefined {
    return this.panel?.active ? this.current?.file : undefined;
  }
  /** Where the next tab opens, set for a swap: that column, without taking focus or coming forward. */
  placement: vscode.ViewColumn | undefined;
  /**
   * The page takes the focus once loaded, set by a caller whose focus would otherwise be lost (the
   * Log's file click: the focus given before the page loads goes nowhere, measured on the workbench's body).
   */
  focusWhenReady = false;
  /** REQ-DIF-055: the key a command is bound to, as a tooltip names it; set by the extension. */
  keyLabel: (command: string) => string | undefined = () => undefined;
  /** REQ-DIF-106: whether chat is there to add a selection to; set by the extension, sent with every redraw. */
  chatAvailable = false;
  /** REQ-DIF-106: the page's last selection, and the chunks it is mapped through. */
  private selection: PaneSelection | undefined;
  private chunks: TwoWayData['chunks'] = [];

  /**
   * REQ-DIF-106: the working-tree file, at the lines the selection stands for, attached
   * to chat. A selection in the other column is moved to the working tree's lines (a line inside a changed block
   * takes the whole block); with no working-tree column, or only lines the working tree deleted, the whole file.
   * The range is a plain 1-based IRange: a `vscode.Range` loses it (measured).
   */
  async addSelectionToChat(): Promise<void> {
    const shown = this.current;
    if (!shown || !this.panel) return;
    const uri = shown.file ?? (shown.workingSide === null ? undefined : shown.uris[shown.workingSide]);
    if (!uri) return;
    const lines = this.selection ? workingLines(this.chunks, this.selection, shown.workingSide) : null;
    const text = shown.workingSide === null ? '' : this.texts[shown.workingSide] ?? '';
    const lengths = splitLines(text);
    const range = lines ? chatRange(lines, (line) => lengths[line]?.length ?? 0) : null;
    await vscode.commands.executeCommand('workbench.action.chat.open', chatAttachArgs(uri, range));
  }

  /**
   * REQ-DIF-055 and REQ-DIF-073: a contributed key reaches the page through
   * its command, for the tab in front only. The page does what its own button does.
   */
  key(action: SideBySideKey): void {
    if (this.panel?.active) void this.panel.webview.postMessage({ kind: 'key', action });
  }

  /** REQ-DIF-107: the word wrap shared by the three tab kinds; set by the extension. */
  wordWrap: WordWrap | undefined;
  get wrapActive(): boolean {
    return this.panel?.active === true;
  }
  /** The working tree's column, or the right one; a declined, oversized file is not opened for its language. */
  async wrapScope(): Promise<vscode.ConfigurationScope | undefined> {
    const shown = this.current;
    if (!shown || !this.panel) return undefined;
    const uri = shown.uris[shown.workingSide ?? 1];
    return this.oversized ? uri : vscode.workspace.openTextDocument(uri).then((document) => document, () => uri);
  }
  postWrap(wrap: Wrap): void {
    void this.panel?.webview.postMessage({ kind: 'wrap', wrap });
  }
  /** REQ-DIF-113: the user's editing keys, shared by the three tab kinds; set by the extension. */
  editorKeys: EditorKeys | undefined;
  postKeys(keys: Record<string, string>, comment: CommentTokens | undefined): void {
    void this.panel?.webview.postMessage({ kind: 'keys', keys, comment });
  }

  /** The tooltips' keys, sent with every redraw so a rebinding shows at the next one. */
  private keys(): Record<SideBySideKey, string | undefined> {
    return Object.fromEntries(SIDE_BY_SIDE_KEYS.map((action) => [action, this.keyLabel(`gongjubao.diffView.${action}`)])) as Record<SideBySideKey, string | undefined>;
  }

  /** The column the tab is showing in; undefined when it is closed or behind another tab. */
  get column(): vscode.ViewColumn | undefined {
    return this.panel?.visible ? this.panel.viewColumn : undefined;
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly repositories: RepositoryManager,
    private readonly diffs: DiffProvider,
    private readonly tokens?: TokenService,
    /** Where `keepCopy` and `keepBlob` name what they kept. */
    private readonly log?: vscode.LogOutputChannel,
  ) {
    // A new theme recolours the columns; the page asks again and drops what it had.
    // On the tokeniser's own event: VS Code's theme event can come before the tokeniser has
    // the new theme, and a page that asks then is answered in the old one.
    this.themed = tokens?.onDidChangeTheme(() => {
      void this.panel?.webview.postMessage({ kind: 'retheme', generation: this.generation });
    }) ?? { dispose: () => undefined };
    // REQ-DIF-119: another GongJuBao write in this tab's repository turns its write controls off.
    this.queueWatch = repositories.git.onRepositoryBusy((root, lock) => {
      if (root === this.writeRoot()) this.guard.lock(this.lockFor(lock));
    });
    // REQ-DIF-103: a tab with an index column or the boxes is redrawn when its repository's index or HEAD
    // moves, whoever moved it: + or − in the Changes view, the boxes of another tab, git outside, a commit. Every write
    // to the index ends in a refresh cycle of the repository (its watcher on `.git/index`, or the write's own refresh),
    // so the tab hears of each one there, and only of its own repository's; the working file has its own watch
    // (REQ-DIF-072).
    this.indexWatch = repositories.onDidRefresh((roots) => {
      const root = this.current?.index?.root ?? this.current?.stage?.root;
      if (root !== undefined && roots.includes(root)) void this.refresh(true);
    });
  }

  private readonly indexWatch: vscode.Disposable;

  private readonly themed: vscode.Disposable;

  /**
   * REQ-DIF-118, REQ-DIF-119: the repository a write of this tab goes to; null for a tab with no write
   * control (a commit against a commit), which never locks.
   */
  private writeRoot(): string | null {
    const shown = this.current;
    return shown ? shown.index?.root ?? shown.stage?.root ?? (shown.workingFile !== null ? shown.workingRoot : null) : null;
  }

  /**
   * REQ-DIF-119: the repository's lock as this tab feels it. A tab whose one write is Save (a plain file
   * write, no column is the index) is locked only by a command that can change the working tree.
   */
  private lockFor(lock: Lock): Lock {
    const shown = this.current;
    if (!shown || this.writeRoot() === null) return null;
    if (lock !== 'index') return lock;
    // The boxes of the files left on the way through the list are written one after the other. Such a write changes
    // no index entry but its own file's, so the boxes of the file shown stay on.
    const leftOnly = shown.stage !== undefined && this.writes.size > 0 && !this.writes.has(indexFile(shown.stage));
    return leftOnly || (shown.index === null && !shown.stage) ? null : lock;
  }

  /** The lock now, for the tab's repository. */
  private lockNow(): Lock {
    const root = this.writeRoot();
    return root === null ? null : this.lockFor(this.repositories.git.busyAt(root));
  }

  /** One write at a time, none while another GongJuBao git command runs in the repository. */
  readonly guard = new WriteGuard((state) => this.postBusy(state),
    () => vscode.l10n.t('Waiting: another git command runs in {0}', this.repositoryLabel()),
    () => this.lockNow());

  private readonly queueWatch: { dispose(): void };

  private repositoryLabel(): string {
    const root = this.writeRoot() ?? '';
    return this.repositories.atRoot(root)?.identity.label ?? root;
  }

  /** For tier 2: each busy state posted to the page, in order. */
  readonly busyPosts: WriteState[] = [];

  private postBusy(state: WriteState): void {
    this.busyPosts.push(state);
    // The last hundred are enough for a test; a long session keeps no more.
    if (this.busyPosts.length > 100) this.busyPosts.splice(0, this.busyPosts.length - 100);
    // A closed tab's webview throws on access; its state is not needed (the next page asks for it).
    try {
      void this.panel?.webview.postMessage({ kind: 'busy', ...state });
    } catch {
      // Disposed.
    }
  }

  /** Bumped whenever the tab shows something else, so a late colour answer is dropped. */
  private generation = 0;
  /** The comparison on screen, as the page knows it; read by a tier-2 test, which plays the page. */
  get shownGeneration(): number {
    return this.generation;
  }
  /**
   * The data last given to the page that is open, none once it closes; read by a tier-2 test, which cannot see the page.
   * A field like `shownLine`: a getter only a test calls is an orphan (`check:orphans`).
   */
  shownData: TwoWayData | undefined;
  /** The line the page on screen was told to open at; read by a tier-2 test. */
  shownLine: number | undefined;

  /**
   * REQ-DIF-122: the staging view shows only the changes not staged yet (Staged ↔ Local, with the
   * arrows). Kept per tab, as Blame is (REQ-BLM-030): the files shown in the tab keep it, and a new tab starts with all
   * changes since HEAD, the boxes' view of before.
   */
  private unstagedOnly = false;

  /** REQ-DIF-127: the files of the Changes view in display order, under its filter; set by the extension. */
  list: (() => readonly WalkFile[]) | undefined;
  /** The list as it was when the user opened the comparison: staging a file moves its row, and not its place here. */
  private order: readonly WalkFile[] = [];
  /** A step along the list runs; and how many comparisons were asked for, so a step ends when the user opens another. */
  private walking = false;
  private opened = 0;
  /** The Save under way: a step along the list waits for it, and then finds no unsaved edits. */
  private saving: Promise<unknown> | undefined;

  /** Two revisions of a file. False when it cannot be shown as text, and the caller opens `vscode.diff`. */
  async show(asked: Comparison): Promise<boolean> {
    const next = this.comparison(asked);
    const order = asked.list ? this.list?.() ?? [] : [];
    const answered = await this.display(next);
    // The user can keep the comparison before, with its unsaved edits.
    if (this.current === next) this.order = order;
    return answered;
  }

  private comparison(asked: Comparison): Shown {
    const unstaged = asked.stage === true && this.unstagedOnly;
    const comparison: Comparison = unstaged ? { ...asked, left: INDEX, leftPath: asked.path, stage: false } : asked;
    const stageMode: StageMode | undefined = asked.stage ? {
      unstaged,
      text: {
        aria: vscode.l10n.t('Unstaged Changes Only'),
        only: vscode.l10n.t('Show only the changes not staged yet (Staged ↔ Local)'),
        all: vscode.l10n.t('Show all changes since HEAD, with the checkboxes (HEAD ↔ Local)'),
        save: vscode.l10n.t('Save your edits first: Space stages only what is saved.'),
        // REQ-DIF-128: the current change's tag and status.
        space: {
          notStaged: vscode.l10n.t('Not staged'),
          staged: vscode.l10n.t('Staged'),
          linesStaged: vscode.l10n.t('{0} of {1} lines staged'),
          differently: vscode.l10n.t('Staged differently'),
          stage: vscode.l10n.t('Stage, then next change'),
          unstage: vscode.l10n.t('Unstage'),
          stageRest: vscode.l10n.t('Stage the rest, then next change'),
          line: vscode.l10n.t('Ctrl+Space stages or unstages one line'),
          change: vscode.l10n.t('Change {0} of {1}'),
          says: vscode.l10n.t('Space: {0}'),
          saveFirst: vscode.l10n.t('Save first'),
          wait: vscode.l10n.t('Wait'),
        },
      },
    } : undefined;
    const working = comparison.right.kind === 'working' ? 1 : comparison.left.kind === 'working' ? 0 : null;
    const indexSide = comparison.right.kind === 'index' || comparison.left.kind === 'index';
    const read = async (path: string, revision: Revision): Promise<string> => {
      if (revision.kind === 'working') return localText(join(comparison.repositoryRoot, path));
      return this.diffs.provideTextDocumentContent(DiffProvider.uriFor({ repositoryRoot: comparison.repositoryRoot, path, revision }));
    };
    const uri = (path: string, revision: Revision): vscode.Uri => (revision.kind === 'working'
      ? vscode.Uri.file(join(comparison.repositoryRoot, path))
      : DiffProvider.uriFor({ repositoryRoot: comparison.repositoryRoot, path, revision }));
    const size = (path: string, revision: Revision): Promise<number | null> => (revision.kind === 'working'
      ? sizeOnDisk(join(comparison.repositoryRoot, path))
      : this.diffs.sizeOf({ repositoryRoot: comparison.repositoryRoot, path, revision }));
    return {
      title: diffTitle(comparison.path, comparison.left, comparison.right, comparison.leftPath),
      read: async () => [await read(comparison.leftPath, comparison.left), await read(comparison.path, comparison.right)],
      sizes: async () => [await size(comparison.leftPath, comparison.left), await size(comparison.path, comparison.right)],
      data: ([left, right]) => {
        const [leftDetail, rightDetail] = diffTooltip(comparison.path, comparison.left, comparison.right, comparison.leftPath).split('\n');
        // REQ-DIF-127: the read-only column's keys.
        const keys = !stageMode ? undefined : unstaged ? vscode.l10n.t('Space stages the change') : vscode.l10n.t('Space stages the change, Ctrl+Space the line');
        const data = twoWayData(
          { title: paneHeading(comparison.leftPath, comparison.left), detail: [leftDetail ?? comparison.leftPath, keys].filter(Boolean).join('\n'), text: left, role: roleOf(comparison.left) },
          { title: paneHeading(comparison.path, comparison.right), detail: rightDetail ?? comparison.path, text: right, role: roleOf(comparison.right) },
        );
        const shown = stageMode ? { ...data, stageMode } : data;
        return comparison.line === undefined ? shown : { ...shown, line: comparison.line };
      },
      asked: asked.stage ? asked : undefined,
      workingFile: working === null ? null : join(comparison.repositoryRoot, working === 1 ? comparison.path : comparison.leftPath),
      workingRoot: comparison.repositoryRoot,
      workingSide: working,
      index: indexSide ? { root: comparison.repositoryRoot, path: comparison.path } : null,
      uris: [uri(comparison.leftPath, comparison.left), uri(comparison.path, comparison.right)],
      file: vscode.Uri.file(join(comparison.repositoryRoot, comparison.path)),
      blame: comparisonBlame(comparison.repositoryRoot, { path: comparison.leftPath, revision: comparison.left }, { path: comparison.path, revision: comparison.right }),
      staged: comparison.left.kind === 'commit' && comparison.left.rev === 'HEAD' && comparison.right.kind === 'index'
        ? { root: comparison.repositoryRoot, path: comparison.path } : undefined,
      stage: comparison.stage ? {
        root: comparison.repositoryRoot,
        path: comparison.path,
        data: async () => {
          const { git } = this.repositories;
          const cwd = comparison.repositoryRoot;
          const head = await git.run(['cat-file', '-e', `HEAD:${comparison.path}`], { cwd, intent: 'read' });
          return {
            index: await read(comparison.path, INDEX).catch(() => ''),
            headExists: head.exitCode === 0,
            workExists: existsSync(join(cwd, comparison.path)),
            text: {
              revert: vscode.l10n.t('Roll back this block'),
              block: vscode.l10n.t('Stage lines {0}–{1}'),
              line: vscode.l10n.t('Stage line {0}'),
              deleted: vscode.l10n.t('Stage the removal of line {0}'),
              differently: vscode.l10n.t('Staged differently from what you see; check to stage what you see.'),
              pending: vscode.l10n.t('Staged when you leave this window'),
              save: vscode.l10n.t('Save to stage your edits'),
              notYet: vscode.l10n.t('Not staged yet'),
            },
          };
        },
      } : undefined,
    };
  }

  /**
   * REQ-DIF-090: any two documents, as another part of VS Code compared them. A writable file on
   * the right is the editable column; everything else is read-only and no arrow writes git.
   */
  showDocuments(left: vscode.Uri, right: vscode.Uri, title: string, workingRoot?: string): Promise<boolean> {
    const text = async (uri: vscode.Uri) => (await vscode.workspace.openTextDocument(uri)).getText();
    const editable = right.scheme === 'file' && vscode.workspace.fs.isWritableFileSystem('file') !== false;
    const describe = (uri: vscode.Uri) => (uri.scheme === 'file' ? vscode.workspace.asRelativePath(uri) : uri.toString(true));
    return this.display({
      title,
      read: async () => [await text(left), await text(right)],
      // A file on disk can be measured; any other document is already in VS Code's memory.
      sizes: async () => [
        left.scheme === 'file' ? await sizeOnDisk(left.fsPath) : null,
        right.scheme === 'file' ? await sizeOnDisk(right.fsPath) : null,
      ],
      data: ([a, b]) => twoWayData(
        { title: describe(left), detail: left.toString(true), text: a, role: 'document' },
        { title: describe(right), detail: right.toString(true), text: b, role: editable ? 'working' : 'document' },
      ),
      workingFile: editable ? right.fsPath : null,
      // A document the user compared, not a path a repository named: nothing to confine it to, unless the caller
      // names the repository the right-hand file is in (REQ-DIF-124), whose saves are then confined and kept.
      workingRoot: editable && workingRoot !== undefined ? workingRoot : null,
      workingSide: editable ? 1 : null,
      index: null,
      uris: [left, right],
      file: right.scheme === 'file' ? right : left.scheme === 'file' ? left : undefined,
      blame: [documentBlame(this.repositories, left), documentBlame(this.repositories, right)],
    });
  }

  /** REQ-BLM-030: the tab's Blame toggle; `blame.last` is read by a tier-2 test. */
  readonly blame = new TabBlame();
  /** REQ-BLM-034: the ignore-revs file, the session list or git's arguments changed; a strip on screen asks again. */
  private readonly blameOptionsWatch = onDidChangeBlameOptions(() => {
    if (this.blame.show && this.current) void this.postBlame(this.current, this.texts);
  });

  /** The toggle's state and each column's gutter (or why it has none), after every redraw and toggle. */
  private async postBlame(shown: Shown, texts: readonly string[]): Promise<void> {
    const answer = await this.blame.answer(this.repositories.git, shown.blame, texts, () => this.current === shown);
    if (!answer) return;
    this.messages.sent({ kind: 'blame' });
    void this.panel?.webview.postMessage({ kind: 'blame', ...answer });
  }

  /**
   * Show `shown`. Over `diffEditor.maxFileSize` it is not read at all: the page says how large it
   * is and offers "Diff Anyway", which comes back here with `anyway`.
   */
  private async display(shown: Shown, anyway = false): Promise<boolean> {
    this.opened++;
    // REQ-DIF-103: boxes still pending are written as the tab shows something else. Only the same file
    // waits for that write (and the rescan after it), as its boxes are read from the index; another file opens at once,
    // its own index entry untouched by the write.
    void this.writeStage();
    await this.written(shown);
    // REQ-DIF-072: the tab is reused (a Compared row, a Changes row), and putting another file
    // on it would drop the Local column's unsaved edits without a word. Only the page holds that
    // text, so the choice is to discard it or keep editing; keeping answers "shown" so nothing
    // else opens in its place.
    if (!anyway && !(await this.mayDiscard(shown))) return true;
    // A document that cannot be read as text — VS Code refuses a binary one — is left to the
    // editor that was going to show it.
    const sides = await this.sides(shown, anyway);
    if ('problem' in sides) {
      if (sides.problem !== null) void safeWindow.showInformationMessage(sides.problem);
      return false;
    }
    await this.put(shown, sides);
    return true;
  }

  /**
   * The write of this file's boxes started earlier and still running (shown e, then f, then e again; or e's write on
   * focus loss, then e again), awaited: its boxes were else drawn from the index before that write, and the next box
   * ticked undid it.
   */
  private async written(shown: Shown): Promise<void> {
    const own = shown.file && this.writes.get(shown.file.fsPath);
    if (!own) return;
    this.waiting++;
    try {
      await own;
    } finally {
      this.waiting--;
    }
  }

  /** Whether `shown` may take the tab: always without unsaved edits, else as the user answers. */
  private async mayDiscard(shown: Shown): Promise<boolean> {
    if (!this.dirty || !this.panel) return true;
    const discardEdits = vscode.l10n.t('Discard Edits');
    const picked = await safeWindow.showWarningMessage(
      vscode.l10n.t('The comparison has unsaved edits ({0}). Discard them to show {1}?', this.panel.title, shown.title),
      { modal: true }, discardEdits);
    if (picked === discardEdits) return true;
    this.panel?.reveal();
    return false;
  }

  /** Both sides read now; over `diffEditor.maxFileSize` only with `anyway`. */
  private async sides(shown: Shown, anyway = false): Promise<Sides> {
    if (!anyway) {
      const limitMb = vscode.workspace.getConfiguration('diffEditor').get<number>('maxFileSize') ?? 50;
      const sizes = await shown.sizes().catch((): [null, null] => [null, null]);
      if (overLimit(sizes, limitMb)) {
        const largest = Math.max(...sizes.map((size) => size ?? 0));
        return { large: {
          ...shown.data(['', '']),
          tooLarge: {
            message: vscode.l10n.t(
              'This comparison was not loaded: one side is {0} MB, over diffEditor.maxFileSize ({1} MB).',
              (largest / (1024 * 1024)).toFixed(1), limitMb),
            button: vscode.l10n.t('Diff Anyway'),
            loading: vscode.l10n.t('Loading both sides'),
            waiting: vscode.l10n.t('Loading both sides…'),
            failed: vscode.l10n.t('Loading both sides failed. Diff Anyway tries again.'),
          },
        } };
      }
    }
    const texts = await shown.read().catch(() => null);
    if (texts === null) return { problem: null };
    const problem = textProblem(texts);
    return problem ? { problem: localise(problem) } : { texts };
  }

  /** `shown` on the tab, with the sides read for it: a new page, or with `walk` in the page that is there. */
  private async put(shown: Shown, sides: Exclude<Sides, { problem: unknown }>, walk?: { place: Place; note: string }, given?: TwoWayData): Promise<void> {
    const built = 'large' in sides ? sides.large : given ?? await this.withStage(shown, shown.data(sides.texts));
    this.current = shown;
    this.dirty = false;
    if ('large' in sides) {
      this.texts = [];
      this.large = sides.large;
      // Nothing to watch: a reload would read the very file this declined to read.
      this.watcher?.dispose();
      this.watcher = undefined;
    } else {
      this.texts = sides.texts;
      this.large = undefined;
      if (shown.workingSide !== null) this.workingText = sides.texts[shown.workingSide];
      this.watch(shown);
    }
    const data = this.large ?? { ...built, revision: ++this.sent };
    if (walk && this.panel) this.swap(this.panel, shown, data, walk);
    else this.present(shown, data);
  }

  /**
   * REQ-DIF-127: another file in the page that is open. The page is not loaded again, so the focus, the column and the
   * keys pressed meanwhile stay; what a new page asks for when it is ready is sent here.
   */
  private swap(panel: vscode.WebviewPanel, shown: Shown, data: TwoWayData, walk: { place: Place; note: string }): void {
    this.selection = undefined;
    panel.title = shown.title;
    this.generation++;
    this.shownLine = undefined;
    // Before the file: the page runs the keys pressed meanwhile as it arrives, and the lock it still shows is the one of
    // the file before, whose write would refuse them.
    this.guard.lock(this.lockNow());
    this.postBusy(this.guard.state);
    this.post(data, walk);
    if (shown.asked) this.onWalk?.(shown.asked.repositoryRoot, shown.asked.path);
    void this.wordWrap?.send(this);
    void this.editorKeys?.send(this);
    if (!this.oversized) void this.postBlame(shown, this.texts);
    this.onShow?.(shown.staged);
    this.publishWorkingFile(shown);
    this.fileShown.fire();
  }

  /** REQ-DIF-127: one step along the list; the page waits for the next file or for `stay`. */
  private async walk(shown: Shown, direction: 1 | -1, stage: boolean, pane: 0 | 1): Promise<void> {
    // One step at a time; the page that asked again stops waiting.
    if (this.walking) {
      void this.panel?.webview.postMessage({ kind: 'stay', generation: this.generation, text: '' });
      return;
    }
    this.walking = true;
    const { generation } = this;
    let stayed: Stayed | undefined;
    try {
      stayed = await this.step(shown, direction, stage, pane);
    } catch (error) {
      stayed = { text: vscode.l10n.t('The next file did not open: {0}.', error instanceof Error ? error.message : String(error)) };
    } finally {
      this.walking = false;
    }
    if (this.generation === generation) void this.panel?.webview.postMessage({ kind: 'stay', generation, ...stayed });
  }

  /** Undefined when another file is shown, here or by the user meanwhile. */
  private async step(shown: Shown, direction: 1 | -1, stage: boolean, pane: 0 | 1): Promise<Stayed | undefined> {
    const { opened } = this;
    await this.saving;
    const now = this.list?.() ?? [];
    const from = shown.asked?.list && { repository: this.repositories.atRoot(shown.asked.repositoryRoot)?.workspacePath ?? '', path: shown.asked.path };
    const order = keepOrder(this.order, now);
    if (!from || !order.some((each) => each.repository === from.repository && each.path === from.path)) {
      return { text: stage ? vscode.l10n.t('There is nothing left to stage below.') : direction === 1 ? vscode.l10n.t('This is the last change.') : vscode.l10n.t('This is the first change.') };
    }
    const held: Stayed = { text: vscode.l10n.t('Save your edits first: Space stages only what is saved.') };
    if (stage && this.dirty) return held;
    const skipped: string[] = [];
    for (const file of filesFrom(order, now, from, direction)) {
      const root = this.repositories.absoluteRoot(file.repository);
      if (file.skip !== undefined || root === undefined) {
        skipped.push(file.skip === 'conflict' ? vscode.l10n.t('{0} (conflict)', file.label)
          : file.skip === 'submodule' ? vscode.l10n.t('{0} (submodule)', file.label)
            : file.skip === 'ignored' ? vscode.l10n.t('{0} (ignored)', file.label) : vscode.l10n.t('{0} (no repository)', file.label));
        continue;
      }
      // Nothing to stop at, and nothing to say: it is staged, as asked.
      if (file.staged && (stage || this.unstagedOnly)) continue;
      const next = this.comparison({ repositoryRoot: root, path: file.path, leftPath: file.path, left: HEAD, right: WORKING, stage: true, list: true });
      await this.written(next);
      const sides = await this.sides(next);
      if (this.opened !== opened) return undefined;
      if ('problem' in sides) {
        skipped.push(sides.problem === null ? vscode.l10n.t('{0} (cannot be read)', file.label) : vscode.l10n.t('{0} (not text)', file.label));
        continue;
      }
      const built = 'texts' in sides ? await this.withStage(next, next.data(sides.texts)) : undefined;
      if (built && 'texts' in sides) {
        if (built.chunks.length === 0) {
          skipped.push(vscode.l10n.t('{0} (no change in the text)', file.label));
          continue;
        }
        // Its boxes were written a moment ago, and the list does not say so yet.
        if (stage && built.stage) {
          const [head, work] = sides.texts.map(splitLines) as [string[], string[]];
          if (stageBlocks(head, splitLines(built.stage.index), work, built.chunks).every((block) => boxState(block) === 'on')) continue;
        }
      }
      // Edits typed and saved while the files were read.
      await this.saving;
      if (stage && this.dirty) return held;
      if (!(await this.mayDiscard(next))) return { text: '', drop: true };
      if (this.opened !== opened || !this.panel) return undefined;
      // The write of the file that is left is started before the next one is shown, and reports a failure by name.
      void this.writeStage(true);
      this.order = order;
      await this.put(next, sides, { place: { pane, at: stage ? 'unstaged' : direction === 1 ? 'first' : 'last' }, note: skippedText(skipped) }, built);
      return undefined;
    }
    const end = stage ? vscode.l10n.t('There is nothing left to stage below.')
      : direction === 1 ? vscode.l10n.t('This is the last change of the Changes list.') : vscode.l10n.t('This is the first change of the Changes list.');
    return { text: [end, skippedText(skipped)].filter(Boolean).join(' ') };
  }

  /** REQ-DIF-129: `data` with the translated sentence for a changed line too long to compare within itself, `{0}` its line. */
  private noted(data: TwoWayData): TwoWayData {
    return data.tooLarge ? data : { ...data, longLine: longLineText() };
  }

  /** Open or reuse the tab and put `data` on it. */
  private present(shown: Shown, given: TwoWayData): void {
    const data = this.noted(given);
    // REQ-DIF-106: a new comparison has no selection yet; its chunks map the next one.
    this.chunks = data.chunks;
    this.stageIndex = data.stage?.index;
    this.selection = undefined;
    const placement = this.panel ? undefined : this.placement;
    this.placement = undefined;
    const panel = this.panel ?? vscode.window.createWebviewPanel(
      'gongjubao.sideBySideDiff', shown.title,
      placement === undefined ? vscode.ViewColumn.Active : { viewColumn: placement, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')] },
    );
    if (!this.panel) {
      this.panel = panel;
      this.blame.show = setting<boolean>('diff.showBlame') === true;
      panel.onDidDispose(() => {
        // REQ-DIF-103: closing writes what is pending.
        void this.writeStage();
        this.panel = undefined;
        this.shownData = undefined;
        this.unstagedOnly = false;
        this.watcher?.dispose();
        this.onClose?.();
      });
      panel.onDidChangeViewState(() => {
        // REQ-DIF-103: the tab going to the back is the window losing focus, for the boxes.
        if (!panel.active) void this.writeStage();
        if (panel.visible) this.onVisible?.();
        if (panel.active) this.fileShown.fire();
      });
      panel.webview.onDidReceiveMessage((raw: unknown) => void this.receive(raw));
    }
    panel.title = shown.title;
    this.generation++;
    this.shownLine = data.line;
    this.shownData = data;
    panel.webview.html = this.html(panel.webview, data);
    if (placement === undefined) panel.reveal();
    this.onShow?.(shown.staged);
    this.publishWorkingFile(shown);
    this.fileShown.fire();
  }

  close(): void {
    this.panel?.dispose();
  }

  /**
   * REQ-DIF-104: Switch to VS Code's Diff Editor. Only the page holds the unsaved text and the scroll, so it is
   * asked for them; its `handover` answer makes the switch.
   */
  requestHandover(): void {
    if (this.panel?.active) void this.panel.webview.postMessage({ kind: 'handover' });
  }

  /**
   * REQ-DIF-121: Open File. Only the page knows its scroll, so it is asked for the top line of its
   * working-tree column; its `openFile` answer opens the file.
   */
  requestOpenFile(): void {
    if (this.panel?.active && this.current?.workingFile) void this.panel.webview.postMessage({ kind: 'openFile' });
  }

  /**
   * The working-tree file in a text editor of this tab's group, as VS Code's own Open File does from its diff: the
   * cursor on the line of the page's last selection (moved to the working tree's lines, as Add Selection to Chat
   * moves it), or else on the page's top line; VS Code reveals it. The diff stays open, with any unsaved text.
   */
  private async openFile(shown: Shown, line: unknown): Promise<void> {
    if (shown.workingSide === null || !shown.workingFile) return;
    const top = typeof line === 'number' && Number.isInteger(line) && line > 0 ? line - 1 : 0;
    const cursor = (this.selection ? workingLines(this.chunks, this.selection, shown.workingSide)?.from : undefined) ?? top;
    // VS Code reloads a document it holds when its file changed on disk, some time later; a reload after the open put
    // the cursor at the end (IT-DIF-121: a document read before the file was written). So the open waits, up to 3 s,
    // until the document holds the text on disk (or unsaved text), as the diff's Save does.
    const opened = await vscode.workspace.openTextDocument(shown.uris[shown.workingSide]);
    const document = await reloaded(opened, shown.workingFile) ?? await liveDocument(opened);
    // The cursor goes with the open, as VS Code's own Open File passes it, and VS Code reveals it.
    // ponytail: the diff's top line is not put at the top. A reveal after the open (`revealRange`, `revealLine`) was
    // undone by the open's own reveal in some runs (measured: alone it held, in the whole `default` label it did not).
    // Upgrade path: an API that opens a document at a scroll position.
    await vscode.window.showTextDocument(document,
      { viewColumn: this.panel?.viewColumn ?? vscode.ViewColumn.Active, preview: false, selection: new vscode.Range(cursor, 0, cursor, 0) });
  }

  /**
   * The same two documents in VS Code's diff editor, in this tab's group, which then closes. Typed text goes into
   * the working file's document, unsaved; the native tab is this extension's own, so `diff.everywhere` leaves it.
   */
  private async handOver(shown: Shown, text: unknown, line: unknown): Promise<void> {
    const panel = this.panel;
    if (!panel) return;
    const [left, right] = shown.uris;
    // The tab is going: its watch on the working file would take the carried-over text for a change behind it.
    this.dirty = false;
    this.watcher?.dispose();
    this.watcher = undefined;
    if (typeof text === 'string' && shown.workingSide !== null) {
      // The open document: one VS Code closed meanwhile keeps its old text and line count, and the edit below would
      // replace only part of the file's text.
      const document = await liveDocument(await documents.open(shown.uris[shown.workingSide]));
      if (splitLines(document.getText()).join('\n') !== splitLines(text).join('\n')) {
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
        if (!(await vscode.workspace.applyEdit(edit))) return;
      }
    }
    const first = typeof line === 'number' && Number.isInteger(line) && line > 0 ? line - 1 : 0;
    this.diffs.ownNative.add(nativeKey(left, right));
    await vscode.commands.executeCommand('vscode.diff', left, right, shown.title,
      { viewColumn: panel.viewColumn, selection: new vscode.Range(first, 0, first, 0) });
    panel.dispose();
  }

  /** REQ-DIF-121: Open File shows only while a column is a working-tree file that exists. */
  private publishWorkingFile(shown: Shown): void {
    this.onWorkingFile?.(shown.workingFile !== null && existsSync(shown.workingFile));
  }

  /**
   * Read both sides again and redraw, keeping the page (and its scroll) as it is. `onlyIfChanged`: redraw only when a
   * text or the index the boxes are drawn from differs from what is on screen.
   */
  async refresh(onlyIfChanged = false): Promise<void> {
    const shown = this.current;
    if (!shown || !this.panel) return;
    // An oversized comparison stays unread until the user says Diff Anyway; a page loaded again can hold an older file.
    if (this.large) {
      if (!onlyIfChanged) this.post(this.large);
      return;
    }
    const texts = await shown.read();
    // Another file shown meanwhile (opened while this one's boxes were written) keeps its own texts.
    if (this.current !== shown) return;
    // The boxes' own write, pending or running, redraws them when it is done; a read of the index
    // before it would draw them from the index it replaces.
    if (onlyIfChanged && (this.pendingStage || this.writes.size > 0)) return;
    const stage = onlyIfChanged && shown.stage ? await shown.stage.data() : undefined;
    if (this.current !== shown) return;
    if (onlyIfChanged) {
      // The working file changed too: its own watch redraws it, and asks first when the page has edits (REQ-DIF-072).
      const working = shown.workingSide;
      if (working !== null && texts[working] !== this.texts[working]) return;
      if (stage?.index === this.stageIndex && texts.every((text, side) => text === this.texts[side])) return;
    }
    this.texts = texts;
    if (shown.workingSide !== null) this.workingText = texts[shown.workingSide];
    // REQ-DIF-121: the file may have gone or come back since the last draw.
    this.publishWorkingFile(shown);
    // Read after the read: a tab closed meanwhile (a test closes it right after Show Diff) has no
    // panel any more, and `this.panel.webview` threw as an unhandled rejection (A's run logs).
    const built = stage ? { ...shown.data(texts), stage } : await this.withStage(shown, shown.data(texts));
    if (this.current !== shown) return;
    const data = { ...built, revision: ++this.sent };
    this.post(data);
    await this.postBlame(shown, texts);
  }

  /** `data` to the page that is open; `walk`: the place to open the next file of the list at, and what was skipped. */
  private post(given: TwoWayData, walk?: { place: Place; note: string }): void {
    const data = this.noted(given);
    this.messages.sent({ kind: 'data' });
    this.shownData = data;
    this.chunks = data.chunks;
    this.stageIndex = data.stage?.index;
    void this.panel?.webview.postMessage({
      kind: 'data', data, generation: this.generation, keys: this.keys(),
      chat: { available: this.chatAvailable, key: this.keyLabel('gongjubao.diffView.addSelectionToChat') }, ...walk,
    });
  }

  /** REQ-DIF-072: the file changed elsewhere — reloaded, unless there are edits to lose. */
  private watch(shown: Shown): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    const file = shown.workingFile;
    if (file === null) return;
    const onDisk = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(join(file, '..')), file.split(/[\\/]/).at(-1) ?? ''));
    const changed = async () => {
      const now = await localText(file);
      if (now === this.workingText) return;
      if (this.dirty) {
        const reload = vscode.l10n.t('Reload from Disk');
        const picked = await safeWindow.showWarningMessage(
          vscode.l10n.t('{0} changed on disk, and this comparison has unsaved edits to it.', vscode.workspace.asRelativePath(file)),
          reload, vscode.l10n.t('Keep My Edits'));
        if (picked !== reload) return;
      }
      await this.refresh();
    };
    onDisk.onDidChange(() => void changed());
    onDisk.onDidCreate(() => void changed());
    onDisk.onDidDelete(() => void changed());
    // REQ-DIF-092: what is typed into the file's editor, before it is saved. Coalesced, and
    // left alone while the page has edits of its own: a prompt per keystroke helps nobody, and
    // the save watcher above still asks.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const typed = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.scheme !== 'file' || event.document.uri.fsPath !== file || this.dirty) return;
      clearTimeout(timer);
      timer = setTimeout(() => void changed(), 250);
    });
    this.watcher = vscode.Disposable.from(onDisk, typed, { dispose: () => clearTimeout(timer) });
  }

  /** The page's messages; public so a tier-2 test can be the page (REQ-ARC-031 checks them all the same). */
  /** The last message each way, for Dump Diagnostics. */
  readonly messages = new MessageLog();

  /**
   * Resolves with the colour answer posted for a `requestTokens`, for a tier-2 test that plays the page: the page
   * itself asks too, so a "last answer" field could hold the page's answer instead of the test's.
   */
  async receive(raw: unknown): Promise<{ pane: 0 | 1; answer: TokenAnswer } | undefined> {
    this.messages.received(raw);
    if (typeof raw !== 'object' || raw === null || receiveFindHistory(raw) || receiveOpenLink(raw)) return;
    const message = raw as FromSideBySide;
    const shown = this.current;
    if (!shown) return;
    // A message about the file that was shown before must not act on this one: its text would go into the wrong file.
    const { generation } = raw as { generation?: unknown };
    // A write or a step names its comparison always.
    const strict = ['save', 'stagePending', 'setIndex', 'stageNow', 'walk'].includes(message.kind);
    if ((strict || generation !== undefined) && generation !== this.generation && message.kind !== 'ready') return;
    switch (message.kind) {
      case 'ready': {
        // The page starts idle; it follows the host from here (a write running, another command's lock).
        this.guard.lock(this.lockNow());
        this.postBusy(this.guard.state);
        void this.wordWrap?.send(this);
        void this.editorKeys?.send(this);
        // The focus given before the page was loaded is lost (opened from the Log, it was on nothing,
        // measured), so a tab opened to be used takes it again once its page can hold it.
        if (this.focusWhenReady) {
          this.focusWhenReady = false;
          this.panel?.reveal(undefined, false);
        }
        await this.refresh();
        return;
      }
      case 'dirty':
        this.dirty = message.dirty === true;
        return;
      case 'handover':
        await this.handOver(shown, message.text, message.line);
        return;
      case 'openFile':
        await this.openFile(shown, message.line);
        return;
      case 'diffAnyway':
        // A load that fails gives the page's button back.
        if (!(await this.display(shown, true))) void this.panel?.webview.postMessage({ kind: 'anywayFailed' });
        return;
      case 'blame':
        // REQ-BLM-030: per tab, kept here so a redraw keeps it.
        this.blame.show = message.show === true;
        await this.postBlame(shown, this.texts);
        return;
      case 'showCommit':
        // REQ-BLM-031: a click on an annotation shows that commit (REQ-BLM-010's Show Commit Details).
        await showCommitFromPage(message.commit);
        return;
      case 'save':
        // REQ-DIF-118: a second Ctrl+S while one is written, or while another git command runs, is refused.
        // A plain file write: only a command that can change the working tree stops it, not an add or a commit.
        // A save built on texts the host has replaced since (typed in the file's editor, drawn 250 ms later) did
        // not see that text: it is not taken as shown, so saveAsVsCode asks before it replaces it. A test's save names none.
        this.saving = this.guard.press(writeWord('saving'), () => this.save(shown, message.text,
          message.revision === undefined || message.revision === this.sent), { file: true });
        await this.saving;
        return;
      case 'walk':
        await this.walk(shown, message.direction === -1 ? -1 : 1, message.stage === true, message.pane === 0 ? 0 : 1);
        return;
      case 'requestTokens':
        return this.answerTokens(shown, message);
      case 'stagePending':
        // REQ-ARC-031: a string or null, and nothing else.
        if (message.text === null) this.pendingStage = undefined;
        else if (typeof message.text === 'string' && shown.stage && !this.oversized) this.pendingStage = { shown, text: message.text, remove: message.remove === true };
        return;
      case 'selection': {
        // REQ-ARC-031: a column and two whole line numbers, in order.
        const { pane, from, to } = message;
        if ((pane === 0 || pane === 1) && Number.isInteger(from) && Number.isInteger(to) && (from as number) >= 0 && (to as number) >= (from as number)) {
          this.selection = { pane, from: from as number, to: to as number };
        }
        return;
      }
      case 'addToChat':
        await this.addSelectionToChat();
        return;
      case 'stageMode':
        // REQ-DIF-122: shown again in the other mode; display writes what the boxes hold first.
        if (!shown.asked) return;
        this.unstagedOnly = message.unstaged === true;
        await this.display(this.comparison(shown.asked));
        return;
      case 'stageNow':
        await this.writeStage();
        return;
      case 'setIndex':
        // REQ-DIF-118: the page built this text from the index it shows. A second arrow while the first
        // is written and the page redrawn would overwrite the first, so it is refused; pressed again, it is built on
        // the new index.
        await this.guard.press(writeWord('staging'), async () => {
          const index = shown.index;
          if (typeof message.text !== 'string' || index === null || this.oversized) return;
          await this.writeIndex(index, message.text);
          this.guard.say(writeWord('refreshing'));
          await this.repositories.refresh(index.root);
          await this.refresh();
        });
        return;
    }
  }

  /** REQ-DIF-072: the working column written to its file, then the repositories rescanned and the page redrawn. */
  private async save(shown: Shown, given: unknown, current = true): Promise<void> {
    // The page's columns are empty while oversized; saving one would empty the file.
    if (typeof given !== 'string' || shown.workingFile === null || this.oversized) return;
    // REQ-ARC-041: a write that does not go through git asks about trust itself.
    if (refuseWhenUntrusted('Saving from the comparison')) return;
    // What the page showed of the file at the press: an editor's text typed after it is the user's to keep.
    const showed = current ? this.workingText : undefined;
    // The page's editor uses `\n`; the file keeps the line ending it had.
    const text = joinLines(splitLines(given), this.workingText === '' ? given : this.workingText);
    const file = shown.workingRoot === null
      ? shown.workingFile
      : containedOnDisk(shown.workingRoot, relative(shown.workingRoot, shown.workingFile));
    if (file === null) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Saving was not started: {0} leaves the repository. Nothing was changed.', shown.workingFile));
      return;
    }
    // The file as it was, kept before it is replaced.
    if (shown.workingRoot !== null && this.log && existsSync(file)
      && !(await keepCopy(this.repositories.git, shown.workingRoot, file, 'Before a save from the comparison', this.log))) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not keep a copy of {0}; nothing was done.', shown.workingFile));
      return;
    }
    // REQ-DIF-120: VS Code's Save, so formatOnSave and the other save participants run; the redraw
    // below shows the file as saved.
    // The editor's unsaved text that the page does not show is replaced only when the user says so.
    if (await saveAsVsCode(file, text, showed) !== 'saved') return;
    this.workingText = text;
    this.dirty = false;
    this.guard.say(writeWord('refreshing'));
    await this.repositories.rescan();
    await this.refresh();
  }

  /**
   * One column's colours for the lines it asked about. Everything in the request is the
   * page's and checked here: the column is 0 or 1, the generation is this tab's, and the
   * range is clamped by the tokeniser. The answer is numbers and colour strings only.
   */
  private async answerTokens(shown: Shown, message: Extract<FromSideBySide, { kind: 'requestTokens' }>): Promise<{ pane: 0 | 1; answer: TokenAnswer } | undefined> {
    const { pane, generation } = message;
    if (!this.tokens || this.oversized || generation !== this.generation || (pane !== 0 && pane !== 1)) return undefined;
    const document = await held(shown.uris[pane]);
    if (!document || generation !== this.generation) return undefined;
    // The other column, so a side of the same file without a shebang takes the language of the side with one.
    const other = [await held(shown.uris[pane === 0 ? 1 : 0])].filter((each) => each !== undefined);
    const answer = await this.tokens.tokens(document, document.version, message.from, message.to, other);
    if (answer && generation === this.generation) {
      this.messages.sent({ kind: 'tokens' });
      void this.panel?.webview.postMessage({ kind: 'tokens', pane, generation, answer });
      return { pane, answer };
    }
    return undefined;
  }

  /** The last write of the boxes started, which a new comparison of another file does not wait for; tier 2 awaits it. */
  staging: Promise<void> | undefined;

  /** The boxes' writes still running, by the absolute path of the file whose index entry each writes. */
  private readonly writes = new Map<string, Promise<void>>();

  /** For tier 2: the index text the page's boxes were last drawn from, which its next choice is written over. */
  stageIndex: string | undefined;

  /** For tier 2: how many comparisons are waiting, before they read anything, for a write of their file. */
  waiting = 0;

  /** REQ-DIF-103: the index text the boxes ask for and have not yet written, for the comparison it was asked in. */
  private pendingStage: { shown: Shown; text: string; remove: boolean } | undefined;

  /** The page's data with the boxes' part, for a comparison staged by checkbox. */
  private async withStage(shown: Shown, data: TwoWayData): Promise<TwoWayData> {
    return shown.stage ? { ...data, stage: await shown.stage.data() } : data;
  }

  /**
   * REQ-DIF-103: the boxes' choice into the index, on focus loss or close. Through
   * the same write as an arrow into the index (`writeIndex`, the entry it replaces kept first). A
   * file HEAD or the working tree does not have, with nothing left of it, loses its index entry.
   * `left`: the page goes on to another file (REQ-DIF-127), whose controls this write does not turn off.
   */
  private writeStage(left = false): Promise<void> {
    const pending = this.pendingStage;
    const target = pending?.shown.stage;
    if (!pending || !target) return Promise.resolve();
    this.pendingStage = undefined;
    const file = indexFile(target);
    // One file's writes run in turn, so the last one registered is the one to wait for.
    const before = this.writes.get(file);
    // The boxes' write waits for the one before it (not refused: it is the user's choice, not a press).
    const write = async (): Promise<void> => {
      await before;
      try {
        if (pending.remove) await this.removeIndex(target);
        else await this.writeIndex(target, pending.text);
      } catch (error) {
        // Callers do not await this (a new comparison of another file, focus loss, close), so a throw
        // is reported here, as a failed git call is, and not left an unhandled rejection.
        void safeWindow.showErrorMessage(vscode.l10n.t('Could not stage {0}: {1}.', target.path, error instanceof Error ? error.message : String(error)));
      }
      try {
        await this.repositories.refresh(target.root);
        // By file, not by comparison: the same file shown again meanwhile is a new comparison of it.
        const now = this.current?.stage;
        if (now?.root === target.root && now.path === target.path) await this.refresh();
      } catch {
        // A rescan or a read that failed: the next one (focus, a file change) draws the page again.
      }
    };
    const done = left ? write() : this.guard.hold(writeWord('staging'), write);
    this.writes.set(file, done);
    this.staging = done;
    void done.then(() => {
      if (this.writes.get(file) === done) this.writes.delete(file);
    });
    return done;
  }

  /** REQ-DIF-103: the file's index entry removed, the blob it held kept first. */
  private async removeIndex(index: { root: string; path: string }): Promise<void> {
    const { git } = this.repositories;
    const cwd = index.root;
    const entry = await this.plainEntry(index);
    if (entry === undefined) return;
    const previous = entry[1];
    if (!previous) return;
    if (this.log && !(await keepBlob(git, cwd, previous, `Before staging from the comparison: the index entry of ${index.path} was blob`, this.log))) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not keep a copy of {0}; nothing was done.', index.path));
      return;
    }
    const removed = await git.run(['update-index', '--force-remove', '--', index.path], { cwd, intent: 'mutate' });
    if (!removed.cancelled && removed.exitCode !== 0) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not stage {0}: {1}.', index.path, gitReason(removed)));
    }
  }

  /**
   * The file's one index entry as `[mode, blob]` (empty for none), or undefined with a message when git holds a conflict
   * (stages 1 to 3) or a submodule there: a write of one entry would end the conflict, or put a blob where a commit is.
   */
  private async plainEntry(index: { root: string; path: string }): Promise<string[] | undefined> {
    const lines = (await this.repositories.git.text(['ls-files', '-s', '--', index.path], { cwd: index.root })).split('\n').filter((line) => line !== '');
    const entry = (lines[0] ?? '').split(/\s+/);
    if (lines.length <= 1 && entry[0] !== '160000') return entry;
    void safeWindow.showErrorMessage(vscode.l10n.t('Could not stage {0}: git shows a conflict or a submodule there. Nothing was done.', index.path));
    return undefined;
  }

  /** REQ-DIF-073: the index side as `text`, by blob and mode, so nothing else is touched. */
  private async writeIndex(index: { root: string; path: string }, text: string): Promise<void> {
    const { git } = this.repositories;
    const cwd = index.root;
    let blob = '';
    const hashed = await git.run(['hash-object', '-w', '--stdin'], { cwd, intent: 'mutate', stdin: text, onStdout: (chunk) => (blob += chunk) });
    // Cancel on a review page ran nothing and is not an error.
    if (hashed.cancelled) return;
    if (hashed.exitCode !== 0) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not stage {0}: {1}.', index.path, gitReason(hashed)));
      return;
    }
    // Read after the queued `hash-object`, so that a git command queued before it (a merge) has ended.
    const entry = await this.plainEntry(index);
    if (entry === undefined) return;
    const [staged, previous] = entry;
    const mode = staged && /^1[0-7]{5}$/.test(staged) ? staged : '100644';
    // The entry being replaced is a blob already; a ref holds it (no copy).
    if (previous && this.log && !(await keepBlob(git, cwd, previous, `Before staging from the comparison: the index entry of ${index.path} was blob`, this.log))) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not keep a copy of {0}; nothing was done.', index.path));
      return;
    }
    const updated = await git.run(['update-index', '--add', '--cacheinfo', `${mode},${blob.trim()},${index.path}`], { cwd, intent: 'mutate' });
    if (updated.cancelled) return;
    if (updated.exitCode !== 0) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not stage {0}: {1}.', index.path, gitReason(updated)));
    }
  }

  private html(webview: vscode.Webview, data: unknown): string {
    const nonce = createNonce();
    const asset = (file: string) => pageFile(this.context.extensionUri, file);
    return webviewDocument({ cspSource: webview.cspSource, nonce, title: 'Comparison', style: asset('side-by-side.css'), viewport: true }, `<div id="side-by-side" role="application" aria-label="Comparison" data-generation="${this.generation}"></div>
<script type="application/json" id="side-by-side-data">${scriptPayload(data)}</script>
${blameTextElement()}
${writeTextElement()}
${findHistoryElement()}
${inlineScript(nonce, asset('side-by-side.js'))}`);
  }

  dispose(): void {
    this.queueWatch.dispose();
    this.indexWatch.dispose();
    this.watcher?.dispose();
    this.blameOptionsWatch.dispose();
    this.themed.dispose();
    this.fileShown.dispose();
    this.panel?.dispose();
  }
}

/** The absolute path of the file whose index entry the boxes write, the key of its running write. */
const indexFile = (target: { readonly root: string; readonly path: string }): string => vscode.Uri.file(join(target.root, target.path)).fsPath;

/** REQ-DIF-127: the files a step went past, by name; the first three of a long row. */
function skippedText(files: readonly string[]): string {
  if (files.length === 0) return '';
  const named = files.slice(0, 3).join(', ');
  return files.length > 3 ? vscode.l10n.t('Skipped {0} and {1} more.', named, files.length - 3) : vscode.l10n.t('Skipped {0}.', named);
}

/**
 * The document of a column, for its colours. An untitled document only while it is still open: opening its URI
 * after it closed makes it again, and VS Code shows it in a tab (a closed `vscode.diff` of two untitled documents came
 * back as two tabs when the page asked for colours late).
 */
async function held(uri: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  if (uri.scheme === 'untitled') return vscode.workspace.textDocuments.find((each) => each.uri.toString() === uri.toString());
  return vscode.workspace.openTextDocument(uri).then((opened) => opened, () => undefined);
}

/** REQ-DIF-129: the sentence for a changed line too long to compare within itself, translated; the page puts the line in `{0}`. */
export const longLineText = (): string => vscode.l10n.t('Line {0} is too long to compare within it: shown as one changed line.', '{0}');
