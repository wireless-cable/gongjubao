import * as vscode from 'vscode';
import { ignoredIn } from '../blame/ignore-revs';
import { MessageLog } from '../diagnostics';
import { changedFilesArgs, parseNameStatus } from '../core/log/files';
import {
  historyArgs, affectedPathsTitle, getVersionConfirmation,
  FIRST_PAGE, HistoryStream,
  nothingChangedHere, outsideScope, repositoryForCommand, repositoryForPath,
  WIDEN_SCOPE_ACTION, restoreFileAtRevisionArgs,
  type HistoryEntry, type HistoryScope,
} from '../core/history/file-history';
import {
  changeArgs, reconcileExpansion, REVERSES, toggleExpansion, type Expansion,
} from '../core/history/accordion';
import {
  isFromHistoryPage, historyMenuMessage, type FromHistory, type HistoryActionId, type HistoryRow, type ToHistory, historyMenuInvocation,
} from '../core/history/protocol';
import { createNonce, webviewDocument, inlineScript } from '../core/log/csp';
import { hunkPatchFor } from '../core/patch/build';
import { applyCommitChange } from '../patch/partial';
import {
  rangeArgs, RangeStream, TRAIL_END_MARKER, looksLikeContentMove, rangeCostWarning,
  type RangeRevision,
} from '../core/history/range';
import { formatDate } from '../core/log/columns';
import { message } from '../core/l10n/message';
import {
  initialTabs, follow, pin, MAX_PINNED_TABS, close as closeTab, activate as activateTab, isFollowing,
  shouldRefollow, type TabState,
} from '../core/history/tabs';
import { containedPath } from '../core/git/containment';
import { gitReason } from '../core/git/delimited';
import { isFullOid } from '../core/git/object-id';
import { isCommitHash } from '../core/log/menu';
import { ancestryArgs, olderFirst } from '../core/diff/hunk-direction';
import { abortOn, refuseWhenUntrusted } from '../git/operations';
import { read } from '../settings';
import { localise } from '../l10n';
import { RevisionFileSystem } from './revision-fs';
import { decodeRepositoryRoot } from '../core/history/file-history';
import type { DiffProvider } from '../diff/content';
import type { Repository, RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';
import { askedIn, askEither, changedMeanwhile, onOneLine, PageQuestions, titled } from '../notify/question';
import { pathsNow, runUnchanged, unchanged } from '../commit/files-now';
import type { Asking } from '../core/question';
import { pageFile } from '../page-files';
import { onPageMessage } from '../views/page-focus';

/** What the view is currently showing. */
type Subject =
  | { readonly kind: 'file'; readonly path: string; readonly until?: string }
  | { readonly kind: 'range'; readonly path: string; readonly start: number; readonly end: number };

/**
 * The History view (REQ-HIS-001…007, REQ-HIS-010…013, REQ-HIS-032).
 *
 * **A webview, not a tree** (REQ-HIS-032), although it has rows and no edges. A
 * `TreeItem` carries a label, an icon, a tooltip, one command and no **content**, checked
 * against the typings, so a diff with selectable lines cannot live inside a row. That is
 * REQ-ARC-010's exception taken a second time, for the same shape of reason as the first.
 *
 * What it costs is stated in the requirement and paid in `src/webview/history.ts`: keyboard
 * navigation, screen-reader semantics, theming and the context menu are all rebuilt there,
 * because a webview gives none of them.
 *
 * Range history and file history share this view deliberately. They answer the same
 * question at different resolutions, and giving them separate surfaces would mean two
 * places to look for "what happened to this code".
 */
export class HistoryView implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'gongjubao.history';

  private view: vscode.WebviewView | undefined;
  /**
   * The repository this view is showing (REQ-HIS-028).
   *
   * *"No command may assume the first repository."* Set from whatever surface asked for a
   * history, and read by everything that then runs git, not `this.repositories.all[0]`, which is
   * correct in a single-root workspace and a guess in any other.
   */
  private acting: string | null = null;
  /**
   * REQ-TW-020: this half's visibility, for the Git/Commit link.
   *
   * Republished rather than the view handed out: the `WebviewView` only exists between resolve
   * and dispose, and the link is registered at activation.
   */
  private readonly visibility = new vscode.EventEmitter<boolean>();
  readonly onDidChangeVisibility = this.visibility.event;

  get visible(): boolean {
    return this.view?.visible === true;
  }

  /** REQ-HIS-032: which revision's diff is open, at most one. */
  private expanded: Expansion = null;

  private subject: Subject | undefined;
  /** REQ-HIS-022, REQ-HIS-023: one permanent following tab plus a bounded pinned set. */
  private tabs: TabState = initialTabs();
  private scope: HistoryScope = 'currentBranch';
  /** Told of every scope change: the adapter publishes it for the toggle's check mark. */
  onScope: (scope: HistoryScope) => void = () => {};
  private entries: HistoryEntry[] = [];
  /**
   * How many revisions the current query asked for (REQ-PERF-012).
   *
   * Grows when the user asks for more. Re-running with a larger limit rather than
   * `--skip`-ing past what is already loaded: `--follow`'s rename detection is what makes
   * this query expensive, and `--skip` does not skip the walk — it skips the *output*, so
   * the second page would cost everything the first did plus the rest. A larger
   * `--max-count` costs the same walk once.
   */
  private limit = FIRST_PAGE;
  /**
   * The subject `limit` was raised for.
   *
   * Reset here rather than beside each of the six places that set `this.subject` — a bound
   * that survived a change of file would open the next history four times as expensive as
   * it needs to be, and one of the six sites would eventually be added without the reset.
   */
  private limitFor: string | null = null;
  /** Whether git had more to give than the limit allowed (REQ-LOG-102). */
  private truncated = false;
  private revisions: RangeRevision[] = [];
  private running: vscode.CancellationTokenSource | undefined;

  private readonly subscriptions: vscode.Disposable[] = [];
  /** Whether the queries should run — the view's visibility, tracked for REQ-HIS-022. */
  private tracking = false;

  constructor(
    private readonly repositories: RepositoryManager,
    private readonly extensionUri: vscode.Uri,
    /** REQ-HIS-027: the same diff machinery every other comparison in this extension uses. */
    private readonly diffs: DiffProvider,
  ) {
    this.subscriptions.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => void this.followActive(editor)),
      /**
       * REQ-HIS-034: the repositories can arrive *after* the editor did.
       *
       * `followActive` resolves through `locate`, which answers nothing until discovery has
       * produced a repository — so on a window reload this view followed nothing and was
       * never asked again. `shouldRefollow` is the narrow condition that fixes it without
       * turning every rescan into a `git log --follow`; see its own comment.
       */
      this.repositories.onDidChange(() => {
        if (!shouldRefollow({
          tracking: this.tracking,
          hasSubject: this.subject !== undefined,
          hasActiveEditor: vscode.window.activeTextEditor !== undefined,
        })) return;
        void this.followActive(vscode.window.activeTextEditor);
      }),
      this.repositories.onDidChangeWithheld(() => this.publish()),
    );
  }

  /** A tab that shows a file without being a text editor: the side-by-side comparison. */
  private comparison: { readonly activeFile: vscode.Uri | undefined } | undefined;

  /**
   * REQ-HIS-022: follow the file a side-by-side comparison shows, as an editor's is followed.
   *
   * The comparison is a webview, so VS Code reports *no* active editor while it is in front, and
   * a click in the Changes pane's Compared section swaps its file without any editor event.
   */
  followComparison(source: { readonly activeFile: vscode.Uri | undefined; readonly onDidShowFile: vscode.Event<void> }): void {
    this.comparison = source;
    this.subscriptions.push(source.onDidShowFile(() => void this.followActive(vscode.window.activeTextEditor)));
  }

  /** Called by the view's visibility change, so the queries stop when nobody looks. */
  setVisible(visible: boolean): void {
    this.tracking = visible;
    if (visible) void this.followActive(vscode.window.activeTextEditor);
  }

  /**
   * REQ-HIS-022: track the active editor.
   *
   * Three guards, each for a reason the requirement gives: nothing at all while hidden,
   * because a `git log --follow` per editor change in a background view is cost for
   * nothing; no *walk* while a pinned tab is in front, because that is what pinning means;
   * and no walk for a file outside a repository, which has no history to show. Only the
   * first stops the following tab's target being updated — see below for why.
   */
  private async followActive(editor: vscode.TextEditor | undefined): Promise<void> {
    if (!this.tracking) return;
    const uri = editor?.document.uri ?? this.comparison?.activeFile;
    const target = uri ? this.repositories.locate(uri) : null;
    this.tabs = follow(this.tabs, target?.path ?? null);
    /**
     * **The tab's target moves; only the walk waits.**
     *
     * `isFollowing` does not guard this whole method: if it did, with a pinned tab in front the
     * following tab would keep pointing at whatever was open when it was last in front.
     * Open a file's history from the log, switch to the explorer, open another file, come
     * back: the following tab would name a file the user had left, or nothing at all, and
     * selecting it would show an empty history that never fills. What the requirement stops
     * while a pinned tab is up is the `git log --follow` — a query for a view nobody is
     * looking at — not the record of which file is active.
     */
    if (!isFollowing(this.tabs)) {
      this.publish();
      return;
    }
    if (!target) {
      this.subject = undefined;
      this.publish();
      return;
    }
    /**
     * **The repository comes from `locate`, not from counting the window** (REQ-HIS-035).
     *
     * `load` runs git in `repository()`, which without `acting` falls back to REQ-HIS-028's
     * "the one, when there is exactly one". In a window with several repositories that answers
     * `undefined` and `load` returns at its first guard — silently, with an empty list, which
     * reads as *"this file has no history"*. Reported against v0.5.0 on a sixty-one repository
     * workspace, where raising the discovery ceiling is what took it past one.
     */
    this.acting = target.root;
    this.subject = { kind: 'file', path: target.path };
    await this.load();
  }

  /** REQ-HIS-023: pin a history the user asked for, evicting the least recently used; at most 3. */
  private pinTab(path: string, range?: { start: number; end: number }): void {
    this.tabs = pin(this.tabs, path, MAX_PINNED_TABS, range);
  }

  /** The tabs, for the view's own chrome. */
  get tabState(): TabState {
    return this.tabs;
  }

  async selectTab(index: number): Promise<void> {
    this.tabs = activateTab(this.tabs, index);
    const tab = this.tabs.tabs[this.tabs.active];
    if (!tab?.path) {
      this.subject = undefined;
      this.publish();
      return;
    }
    this.subject = tab.range
      ? { kind: 'range', path: tab.path, start: tab.range.start, end: tab.range.end }
      : { kind: 'file', path: tab.path };
    await this.load();
  }

  /** The following tab refuses to close, wherever the request comes from. */
  closeTab(index: number): void {
    this.tabs = closeTab(this.tabs, index);
    this.publish();
  }

  /**
   * REQ-HIS-001, REQ-HIS-006, REQ-HIS-007, REQ-HIS-025.
   *
   * Resolved by **root and path**, not by what is on disk. `locate` answers `undefined` for a
   * scheme that is not `file` and for a path its resolver does not own, which is every deleted
   * file and every revision URI this extension mints, and those must still show a history: the file's history is wanted
   * even when the file does not exist locally any more. `locate` is still asked first, because it knows about workspace-relative paths
   * and nested repositories; `repositoryForPath` is the answer when it declines.
   */
  async show(
    uri: vscode.Uri,
    options: { until?: string; preserveFocus?: boolean } = {},
  ): Promise<void> {
    const target = this.repositories.locate(uri)
      ?? this.pathOf(uri);
    if (!target) {
      void safeWindow.showInformationMessage(vscode.l10n.t('That file is not in a repository this window knows about.'));
      return;
    }
    this.acting = target.root;
    this.subject = { kind: 'file', path: target.path, ...(options.until ? { until: options.until } : {}) };
    // REQ-HIS-023: asked for by name, so it pins rather than displacing what is followed.
    this.pinTab(target.path);

    /**
     * **Revealed before the walk, not after it** (REQ-PERF-012).
     *
     * `.focus` was awaited *after* `load()`, so the view appeared only once the history had
     * finished arriving — eighteen seconds on a long-lived file in a large repository. The
     * reveal costs nothing and is what tells the user their click was heard, so it happens
     * first and the rows fill in underneath it.
     *
     * `preserveFocus` is for the caller that has something better to give focus to. The log
     * opening a file's diff is that caller: the diff opens first and this reveals without
     * taking focus back, so the diff does not wait for the history.
     */
    if (options.preserveFocus) {
      this.view?.show?.(true);
    } else {
      await vscode.commands.executeCommand(`${HistoryView.viewId}.focus`);
    }
    await this.load();
  }

  /** REQ-HIS-010: the selected range, or the caret's line when nothing is selected. */
  async showForSelection(editor: vscode.TextEditor): Promise<void> {
    const target = this.repositories.locate(editor.document.uri);
    if (!target) return;
    // REQ-HIS-028: the surface that asked decides the repository, here as in `show`.
    this.acting = target.root;
    const selection = editor.selection;
    // "If nothing is selected, the history will be displayed for the current line" —
    // The specification's documented behaviour, and the reason this is not an error case.
    const start = selection.start.line + 1;
    const end = selection.isEmpty ? start : selection.end.line + 1;

    // REQ-HIS-012: warn before an expensive run, having counted first.
    const counted = await this.repositories.git.text(
      ['rev-list', '--count', 'HEAD', '--', target.path], { cwd: target.root },
    );
    const warning = rangeCostWarning(
      Number.parseInt(counted.trim(), 10) || 0,
      read<number>('history.rangeWarningThreshold') ?? 1000,
    );
    if (warning) {
      const proceed = await safeWindow.showWarningMessage(localise(warning), 'Trace Anyway');
      if (proceed !== 'Trace Anyway') return;
    }

    this.subject = { kind: 'range', path: target.path, start, end };
    // A selection history is a pinned tab like any other, and lines 10-20 of a file is a
    // different history from the file.
    this.pinTab(target.path, { start, end });
    await this.load();
    await vscode.commands.executeCommand(`${HistoryView.viewId}.focus`);
  }

  /** REQ-HIS-003: widen from the current branch to every branch. */
  /**
   * REQ-HIS-003: the current branch by default, every branch on request — from the view's
   * title bar, or from the offer `revealCommit` makes. The description says which, because a
   * history that silently includes other branches reads as this branch's.
   */
  async setScope(scope: HistoryScope): Promise<void> {
    this.scope = scope;
    this.onScope(scope);
    if (this.view) this.view.description = scope === 'allBranches' ? vscode.l10n.t('all branches') : '';
    await this.load();
  }

  /** The title-bar toggle (`gongjubao.toggleHistoryAllBranches`); resolves to the scope it set. */
  async toggleAllBranches(): Promise<HistoryScope> {
    await this.setScope(this.scope === 'allBranches' ? 'currentBranch' : 'allBranches');
    return this.scope;
  }

  /**
   * REQ-HIS-003: a commit outside the current scope is said, not hidden.
   *
   * Returning `false` when the commit is genuinely unknown keeps "you filtered it out"
   * distinct from "there is no such commit" — the same distinction REQ-LOG-080 draws in
   * the log, for the same reason.
   */
  async revealCommit(hash: string): Promise<boolean> {
    if (this.entries.some((entry) => entry.hash.startsWith(hash))) return true;
    const repository = this.repository();
    if (!this.subject || !repository || this.scope === 'allBranches') return false;
    // Older than the rows loaded so far is not outside the scope; a commit HEAD does not
    // contain is. History loads a bounded window, so "not among the rows" alone would say
    // "filtered out" about every commit past it.
    const contained = await this.repositories.git.run(
      ['merge-base', '--is-ancestor', '--end-of-options', hash, 'HEAD'], { cwd: repository.root });
    if (contained.exitCode === 0) return false;
    const choice = await safeWindow.showWarningMessage(
      localise(outsideScope(hash.slice(0, 8), this.subject.path)),
      WIDEN_SCOPE_ACTION,
    );
    if (choice === WIDEN_SCOPE_ACTION) {
      await this.setScope('allBranches');
      return this.entries.some((entry) => entry.hash.startsWith(hash));
    }
    return false;
  }

  /**
   * Run the query.
   *
   * REQ-HIS-012 requires progress, cancellation and streaming for the range case. The
   * output is streamed into the parser as it arrives and the tree is refreshed on each
   * chunk, so the first revisions appear while git is still walking.
   */
  private async load(): Promise<void> {
    const subject = this.subject;
    const repository = this.repository();
    if (!subject || !repository) return;

    this.running?.cancel();
    const cancellation = new vscode.CancellationTokenSource();
    this.running = cancellation;
    const key = `${subject.kind}:${subject.path}:${
      subject.kind === 'range' ? `${subject.start}-${subject.end}` : subject.until ?? ''}`;
    if (key !== this.limitFor) {
      this.limit = FIRST_PAGE;
      this.limitFor = key;
    }

    this.entries = [];
    this.revisions = [];
    this.truncated = false;
    // Beside the walk, not before it: the rows must not wait on a file read to start arriving.
    void this.refreshIgnored();
    // REQ-NTF-013: the wait starts when the query does, not when the first byte arrives —
    // the whole point of the pattern is the gap before anything arrives at all.
    this.post({ kind: 'waiting', waiting: true, key: `history:${key}` });

    await safeWindow.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: subject.kind === 'range'
          ? `History for lines ${subject.start}–${subject.end} of ${subject.path}`
          : `History for ${subject.path}`,
        cancellable: true,
      },
      async (_progress, token) => {
        token.onCancellationRequested(() => cancellation.cancel());
        const range = new RangeStream();
        const stream = new HistoryStream();
        const args = subject.kind === 'range'
          ? rangeArgs(subject.path, subject.start, subject.end)
          : historyArgs(subject.path, this.scope, {
              directory: await this.isDirectory(repository.root, subject.path),
              // REQ-PERF-012: bounded, and **one more than the bound** so that "exactly the
              // limit" can be told from "the limit, and there are more". Without the extra
              // one a history of precisely 1 000 revisions would claim to be truncated for
              // ever, and the *user* would be the one told something untrue.
              limit: this.limit + 1,
              ...(subject.until ? { until: subject.until } : {}),
            });

        const result = await this.repositories.git.run(args, {
          cwd: repository.root,
          signal: abortOn(cancellation.token),
          onStdout: (chunk) => {
            // Streamed rather than accumulated: REQ-HIS-012 wants rows within a second on
            // a file `git log -L` will take much longer than that to finish walking.
            //
            // **Incrementally** since WP-5.20: this appended to a buffer and re-parsed all
            // of it on every chunk, which is quadratic in the stream and runs on the
            // extension-host main thread. Both streams keep what is parsed.
            if (subject.kind === 'range') {
              this.revisions = range.push(chunk);
            } else {
              stream.push(chunk);
              this.entries = [...stream.entries];
            }
            this.publish();
          },
        });

        // A newer load has its own rows by now.
        if (this.running !== cancellation) return;
        // What a cancelled or failed git was still printing is cut anywhere, also in the middle of a path.
        const ended = result.exitCode === 0 && !result.cancelled;
        if (subject.kind === 'range') {
          if (!ended) this.revisions = range.whole;
        } else {
          const all = ended ? stream.end() : stream.entries;
          // The extra one is the evidence, not a row: it is dropped from what is shown and
          // remembered as "there is more" (REQ-LOG-102 — a partial answer is never
          // presented as a whole one).
          this.truncated = all.length + stream.refused > this.limit;
          this.entries = this.truncated ? all.slice(0, this.limit) : all;
        }
      },
    );

    // Only its own: a newer load that started meanwhile is still running.
    if (this.running === cancellation) this.running = undefined;
    // Before `publish`, so the rows and the end of the wait land in that order and the
    // indicator never flashes back on over content that has arrived.
    this.post({ kind: 'waiting', waiting: false, key: `history:${key}` });
    this.publish();
  }

  private async isDirectory(root: string, path: string): Promise<boolean> {
    try {
      const stat = await vscode.workspace.fs.stat(vscode.Uri.file(`${root}/${path}`));
      return stat.type === vscode.FileType.Directory;
    } catch {
      return false;
    }
  }

  // --- The webview (REQ-HIS-032) -----------------------------------------------------

  /** The questions over the page (REQ-NTF-021). */
  readonly questions = new PageQuestions({
    visible: () => this.visible,
    post: (message) => void this.view?.webview.postMessage(message),
    focus: () => this.view?.show(false),
  });

  resolveWebviewView(view: vscode.WebviewView): void {
    this.questions.gone();
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'out')],
    };
    view.webview.html = this.html(view.webview);
    onPageMessage(view, (raw: unknown) => {
      if (this.questions.takes(raw)) return;
      // REQ-ARC-031: a webview restored from an older build can post messages this one never
      // wrote, and this view's actions write to the working tree. Checked against the
      // declared set, never interpolated.
      // Not a menu item, which runs from VS Code's menu (`runMenuItem`), never from a page message.
      if (!isFromHistoryPage(raw)) {
        console.warn('gongjubao: discarded an unrecognised history message');
        return;
      }
      void this.receive(raw);
    });
    view.onDidChangeVisibility(() => {
      this.visibility.fire(view.visible);
      // **Restore before tracking resumes.** `setVisible` starts a fresh `load()`, which
      // sets `entries = []` synchronously, so publishing after it sends a list of no rows —
      // an empty view for as long as git takes to answer, every time the sidebar comes
      // back. Restoring first republishes the list as it still stands, and the fresh one
      // streams in over it.
      if (view.visible) this.restore();
      else this.questions.gone();
      this.setVisible(view.visible);
    });
    this.restore();
    this.setVisible(view.visible);
  }

  /**
   * The rows, **and the open row's diff**.
   *
   * The webview is not retained while hidden — REQ-ARC-033 is explicit that it is not — so
   * switching to the explorer and back tears the page down and re-runs its script. It
   * restores which row was open from its own persisted state, but the diff it had for that
   * row is gone, and nothing on the page asks again: from its side that diff was requested
   * long ago. The row therefore reads `Loading…` for ever.
   *
   * `expanded` here survived, so the answer is to send the diff back with the rows.
   */
  private restore(): void {
    this.shownPath = null;
    this.publish();
  }

  /** The file whose rows the page has: its open row's diff is this file's change, which Apply and Revert take. */
  private shownPath: string | null = null;

  /** Public so a tier-2 test can drive the view without a rendered webview. */
  /** The last message each way, for Dump Diagnostics. */
  readonly messages = new MessageLog();

  /**
   * An item of VS Code's row menu, clicked on the row whose context the page wrote. Checked as the
   * page's messages are (REQ-ARC-031); refused, it runs nothing.
   */
  async runMenuItem(command: string, context: unknown): Promise<void> {
    const message = historyMenuMessage(command, context);
    if (!message) {
      console.warn(`gongjubao: refused a History menu context for ${command}`);
      return;
    }
    await this.receive(message);
  }

  async receive(message: FromHistory): Promise<void> {
    this.messages.received(message);
    switch (message.kind) {
      case 'activate':
        // A hash and nothing else — `sendDiff` evaluates what it is given as a revision,
        // and a webview message is not trusted input (REQ-ARC-031), as `goToRevision` says.
        if (!isCommitHash(message.hash)) return;
        this.expanded = toggleExpansion(this.expanded, message.hash);
        if (this.expanded) await this.sendDiff(this.expanded);
        return;
      case 'openRevision':
        await vscode.commands.executeCommand(
          'gongjubao.showFileAtRevision', message.hash, this.subject?.path);
        return;
      case 'loadMore':
        // **Four times, not "all of it".** The point of the bound is that an unbounded walk
        // of a long-lived file is eighteen seconds; replacing it with one unbounded walk the
        // moment the user asks would simply move that wait rather than remove it. Each step
        // is a walk of its own, and each is bounded.
        this.limit *= 4;
        await this.load();
        return;
      case 'selectTab':
        await this.selectTab(message.index);
        return;
      case 'trustWithheld':
        await vscode.commands.executeCommand('gongjubao.trustWithheld');
        return;
      case 'closeTab':
        this.closeTab(message.index);
        return;
      case 'command': {
        // REQ-HIS-004: the row menu's commands, refused unless the table offers them and the
        // hash is a hash — a webview message is not trusted input (REQ-CMD-012).
        const repository = this.repository();
        const path = this.subject?.path;
        if (!repository || !path || !isCommitHash(message.hash)) return;
        const file = vscode.Uri.file(`${repository.root}/${path}`);
        const invocation = historyMenuInvocation(message.command, message.hash, path, file.toString(), message.whole === true);
        if (!invocation) return;
        // Annotate acts on an editor showing the file, so the file is opened first.
        if (invocation.command === 'gongjubao.annotateRevision') {
          await vscode.window.showTextDocument(file, { preview: true });
        }
        await vscode.commands.executeCommand(invocation.command, ...invocation.args, this.questions);
        return;
      }
      case 'action':
        if (message.action === 'compareVersions') {
          await this.compareVersions(message.hash, message.other);
          return;
        }
        await this.applyChange(message.action, message.hash, message.lines);
        return;
    }
  }

  /** REQ-HIS-032: the commit's change to the file being followed, for the open row. */
  private async sendDiff(hash: string): Promise<void> {
    const repository = this.repository();
    const path = this.subject?.path;
    if (!repository || !path) return;
    const diff = await this.repositories.git.text(changeArgs(hash, path), { cwd: repository.root });
    // Another file was chosen while git ran; `publish` sends that one's.
    if (this.subject?.path !== path) return;
    this.post({
      kind: 'diff',
      path,
      hash,
      diff,
      // A commit that did not touch this path is a state, not a failure — a rename walked
      // past, or a range history whose trail crossed a commit that moved other files.
      note: diff.trim() === '' ? localise(nothingChangedHere(path, hash.slice(0, 8))) : null,
    });
  }

  /**
   * REQ-HIS-032's two actions, which are REQ-DIF-043's operation (REQ-DIF-043).
   *
   * Reused rather than reimplemented, as the requirement requires: `hunkPatchFor` is the same
   * `parsePatch` + `buildFilePatch` the diff editor's hunk actions use, and the constraint
   * carries over — the working tree is the only side written, and the result is an unstaged
   * change rather than a commit.
   */
  private async applyChange(
    action: HistoryActionId,
    hash: string,
    lines?: ReadonlyArray<{ start: number; end: number }>,
  ): Promise<void> {
    const repository = this.repository();
    const path = this.subject?.path;
    if (!repository || !path || !isCommitHash(hash)) return;

    const diff = await this.repositories.git.text(changeArgs(hash, path), { cwd: repository.root });
    // No selection means the whole of the commit's change to this file, which one range
    // covering every line expresses without a second code path.
    const ranges = lines && lines.length > 0
      ? lines
      : [{ start: 1, end: Number.MAX_SAFE_INTEGER }];
    const patch = hunkPatchFor(diff, path, ranges);
    if (!patch) {
      void safeWindow.showInformationMessage(
        localise(nothingChangedHere(path, hash.slice(0, 8))));
      return;
    }

    // The Log's file menu's guards, words and report, from one implementation.
    await applyCommitChange(this.repositories, {
      root: repository.root, hash, path, patch,
      reverse: REVERSES[action === 'revertChange' ? 'revert' : 'cherry-pick'],
      lines: lines !== undefined && lines.length > 0,
    }, this.questions);
  }

  /**
   * REQ-HIS-027: diff this file between two selected revisions.
   *
   * The log's `Compare Versions` under a different gesture, so it goes through the same
   * command rather than opening its own diff — one implementation of "compare two revisions",
   * which is the rule `WP-5.6` recorded after finding two of them.
   */
  private async compareVersions(hash: string, other?: string): Promise<void> {
    const repository = this.repository();
    const path = this.subject?.path;
    if (!repository || !path || !isCommitHash(hash)) return;
    if (!other || !isCommitHash(other)) {
      void safeWindow.showInformationMessage(
        vscode.l10n.t('Ctrl-click a second revision to compare it with this one.'));
      return;
    }
    // Oldest on the left, which is what a diff of two points in a history means whichever
    // order they were clicked in — and which is also what REQ-DIF-045 needs to be true before
    // it reads the right-hand side's ancestry. One decision, one implementation: the same
    // `olderFirst` orders `Compare Versions`' hand-picked pair.
    const ancestor = await this.repositories.git.run(
      ancestryArgs(other, hash), { cwd: repository.root },
    );
    const [left, right] = olderFirst(hash, other, ancestor.exitCode === 0);
    await this.diffs.openDiff({
      repositoryRoot: repository.root,
      path,
      left: { kind: 'commit', rev: left },
      right: { kind: 'commit', rev: right },
    });
  }

  private post(message: ToHistory): void {
    this.messages.sent(message);
    void this.view?.webview.postMessage(message);
  }

  /** Send the rows the view should be showing now. */
  private publish(): void {
    const rows = this.rows();
    const withheld = this.repositories.withheldNotice();
    /**
     * **Only against a finished list.**
     *
     * `load()` sets `entries = []` and refills it chunk by chunk, so for the whole of a
     * query the list here is a prefix of the answer — and for one synchronous instant it is
     * empty. Reconciling against that drops an expansion whose row is simply in a chunk not
     * yet parsed. Worse, `setVisible` starts a load and `restore` publishes immediately
     * after it, so the publish that exists to bring the open row *back* was the one closing
     * it: measured in a rendered window as three rows, none expanded, and no diff at all.
     *
     * `running` is cleared before the final `publish` of a load, so the list is reconciled
     * exactly once per query, when it is whole.
     */
    if (!this.running) {
      this.expanded = reconcileExpansion(this.expanded, rows.map((row) => row.hash));
    }
    this.post({
      kind: 'rows',
      rows,
      // Reconciled just above, so this is the open row *after* the new list is accounted for.
      open: this.expanded,
      tabs: this.tabs.tabs.map((tab, index) => ({
        // The following tab's path alone: the page writes "Following" before it.
        label: tab.kind === 'following'
          ? tab.path ?? ''
          : tab.range ? `${tab.path}:${tab.range.start}-${tab.range.end}` : (tab.path ?? ''),
        kind: tab.kind === 'following' ? 'following' : 'pinned',
        active: index === this.tabs.active,
      })),
      empty: withheld?.text ?? this.emptyMessage(),
      ...(withheld ? { trust: withheld.button } : {}),
      path: this.subject?.path ?? null,
      truncated: this.truncated,
    });
    // The page dropped the other file's diffs with these rows. After them, as `expanded` is reconciled above.
    const path = this.subject?.path ?? null;
    if (path === this.shownPath) return;
    this.shownPath = path;
    if (this.expanded) void this.sendDiff(this.expanded);
  }

  /** The message shown instead of rows, or `null` when there are rows. */
  private emptyMessage(): string | null {
    if (!this.subject) return 'Open a file and run Show History.';
    if (this.subject.kind === 'range') {
      return this.revisions.length === 0 ? 'No commit changed these lines.' : null;
    }
    return this.entries.length === 0 ? 'No commits touch this path in the current scope.' : null;
  }

  /** REQ-BLM-034: the revisions the repository's ignore-revs file lists, for the rows' mark. */
  private ignored: ReadonlySet<string> = new Set();

  /** REQ-BLM-034: read the ignore-revs file again (it changed, or another subject is shown). */
  async refreshIgnored(): Promise<void> {
    const repository = this.repository();
    const subject = this.subject;
    const ignored = repository ? await ignoredIn(this.repositories.git, repository.root) : new Set<string>();
    if (this.subject !== subject) return;
    this.ignored = ignored;
    this.publish();
  }

  /** Public for tier 2: the rows a user sees, without a webview to read them out of. */
  rows(): HistoryRow[] {
    if (!this.subject) return [];
    if (this.subject.kind === 'range') {
      const rows: HistoryRow[] = this.revisions.map((revision) => ({
        hash: revision.hash,
        subject: looksLikeContentMove(revision.diff)
          ? `${revision.subject} (replaced the whole range)`
          : revision.subject,
        author: revision.author,
        date: formatDate(revision.date, 'absolute'),
        ...(this.ignored.has(revision.hash) ? { ignored: true } : {}),
      }));
      // REQ-HIS-011: the trail's end is always marked, and has no diff to expand.
      if (rows.length > 0) {
        rows.push({ hash: '', subject: TRAIL_END_MARKER, author: '', date: '', terminal: true });
      }
      return rows;
    }
    return this.entries.map((entry) => ({
      hash: entry.hash,
      subject: entry.subject,
      author: entry.author,
      date: formatDate(entry.date, 'absolute'),
      ...(entry.rename ? { rename: entry.rename } : {}),
      ...(this.ignored.has(entry.hash) ? { ignored: true } : {}),
    }));
  }

  /**
   * A path this window can show history for, whether or not it exists (REQ-HIS-025).
   *
   * Handles this extension's own revision URIs as well as files: asking for the history of a file
   * opened at a revision is the same case, and
   * `RevisionFileSystem.uriFor` puts the repository in the authority and the path after the
   * revision.
   */
  /**
   * The repository to run git in (REQ-HIS-028).
   *
   * The one this view was pointed at, and — only when the window has exactly one — that one.
   * With several and nothing to go on it answers `undefined`, because "the first" is a guess
   * and these commands read and write blobs.
   */
  private repository(): Repository | undefined {
    const root = repositoryForCommand(this.acting, this.repositories.all.map((each) => each.root));
    return root === null ? undefined : this.repositories.all.find((each) => each.root === root);
  }

  private pathOf(uri: vscode.Uri): { root: string; path: string } | null {
    const roots = this.repositories.all.map((repository) => repository.root);
    if (uri.scheme === RevisionFileSystem.scheme) {
      const root = decodeRepositoryRoot(uri.authority);
      const [, ...rest] = uri.path.replace(/^\/+/, '').split('/');
      const path = rest.join('/');
      return roots.includes(root) && path !== '' ? { root, path } : null;
    }
    return repositoryForPath(uri.fsPath, roots);
  }

  /** Which revision's diff is open, for a test that cannot read the DOM. */
  get openRevision(): string | null {
    return this.expanded;
  }

  private html(webview: vscode.Webview): string {
    const nonce = createNonce();
    const asset = (file: string) => pageFile(this.extensionUri, file);
    return webviewDocument({ cspSource: webview.cspSource, nonce, title: 'History', style: asset('history.css'), viewport: true }, `<div id="tabs"></div>
<div id="rows" role="listbox" aria-label="Revisions"></div>
${inlineScript(nonce, asset('history.js'))}`);
  }

  /** REQ-HIS-005: every path a revision touched, not only the one being followed. */
  async showAllAffected(hash: string): Promise<void> {
    const repository = this.repository();
    if (!repository) return;
    // Asked of git, also for a revision on view: its row knows only the paths the history follows.
    const paths = parseNameStatus(await this.repositories.git.text(changedFilesArgs(hash), { cwd: repository.root }))
      .map((file) => file.path);

    const picked = await vscode.window.showQuickPick(paths, {
      title: localise(affectedPathsTitle(hash.slice(0, 8))),
      placeHolder: localise(message('{0} {0,choice,0#paths|1#path|2#paths}', paths.length)),
    });
    if (picked) await this.show(vscode.Uri.file(`${repository.root}/${picked}`));
  }

  /** REQ-HIS-021: overwrite the working-tree copy, after a confirmation naming both. */
  async getVersion(hash: string, path: string, page?: Asking): Promise<void> {
    // Writes to the working tree without going through git, so `GitExecutor`'s own trust
    // gate never sees it (REQ-ARC-041).
    const repository = this.repository();
    if (refuseWhenUntrusted('Get Version', undefined, repository && { git: this.repositories.git, root: repository.root })) return;
    if (!repository) return;
    // This command is registered, so anything in the window can invoke it with arguments
    // of its choosing — and it writes. `../../../etc/passwd` joined to a repository root
    // resolves clean out of it, measured. The confirmation names the path, but a guard
    // that depends on somebody reading a modal carefully is not a guard.
    const contained = containedPath(path);
    if (!contained || !isCommitHash(hash)) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Get Version was not started: {0} is outside the repository. Nothing was changed.', path));
      return;
    }
    // Before the question: a row older than a rename, or one that deletes the file, has no version to get.
    // By the full ID from here on: a short one can come to name another commit while the question is open.
    const commit = (await this.repositories.git.textOrNull(['rev-parse', '--verify', '--quiet', `${hash}^{commit}`], { cwd: repository.root }))?.trim() ?? '';
    const there = isFullOid(commit) ? await this.repositories.git.textOrNull(['ls-tree', '-z', commit, '--', contained], { cwd: repository.root }) : null;
    if (there === null || !/^\d+ blob /.test(there)) {
      void safeWindow.showWarningMessage(there === null
        ? vscode.l10n.t('Get Version was not started: git could not read {0} at {1}. Nothing was changed.', contained, hash.slice(0, 8))
        : vscode.l10n.t('Get Version was not started: there is no file {0} at {1}. Nothing was changed.', contained, hash.slice(0, 8)));
      return;
    }
    const { git } = this.repositories;
    const { root } = repository;
    const now = () => pathsNow(git, root, [contained]);
    const before = await now();
    const confirmed = await askEither(page, askedIn(this.repositories.all, root, {
      ...titled(localise(getVersionConfirmation(onOneLine(path), hash.slice(0, 8))), vscode.l10n.t('Local changes to this file will be lost.')),
      buttons: ['Overwrite'],
      repository: { git, root },
    }));
    if (confirmed !== 'Overwrite') return;

    // git writes the file, not this extension. `show` into `writeFile` accepted
    // `.git/hooks/pre-commit` and followed a checked-out symlink out of the repository;
    // `restore` refuses both, and a failed read, such as a corrupt object, leaves the file alone.
    const restored = await runUnchanged(git, restoreFileAtRevisionArgs(commit, contained), { cwd: root }, async (seen) => unchanged(before, await now(), seen));
    if (restored === null) {
      changedMeanwhile(vscode.l10n.t('Get Version'));
      return;
    }
    // Cancel on its review page ran nothing and is not an error.
    if (restored.cancelled) return;
    if (restored.exitCode !== 0) {
      void safeWindow.showErrorMessage(
        vscode.l10n.t('Could not read {0} at {1}: {2}.', contained, hash.slice(0, 8), gitReason(restored)),
      );
      return;
    }
    await this.repositories.rescan();
  }

  dispose(): void {
    this.running?.cancel();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.visibility.dispose();
  }
}
