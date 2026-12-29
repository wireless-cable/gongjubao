import { ISSUE_TIME_LIMIT_MS, issueMatches } from './issue-match';
import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { favouriteBranches, recentBranches } from '../branches/popup';
import { branchListArgs, parseBranchRefs } from '../core/branches/popup';
import { isHideable, toggleColumn, normaliseLayout, type ColumnLayout } from '../core/log/columns';
import { ignoredIn } from '../blame/ignore-revs';
import { UPSTREAMS_ARGS, parseUpstreams, incomingArgs, upstreamName, upstreamsFor, type Tracking } from '../core/log/incoming';
import { createNonce, webviewDocument, inlineScript } from '../core/log/csp';
import { layout } from '../core/log/layout';
import {
  graphArgs, streamGraphArgs, hashPageArgs, packEdges, mergePages, pageOfHashes, GRAPH_FIELDS, GraphSplitter, type GraphRecord, linearRuns,
  type GraphQuery,
} from '../core/log/order';
import { repositoriesInScope } from '../core/workspace/scope';
import { shouldShowIdentity } from '../core/workspace/identity';
import { historyCouldHaveChanged, historySignals, shallowNotice, emptyRepositoryMessage, type HistorySignal } from '../core/repository/state';
import {
  commitGraphDecision, writeCommitGraphArgs, COMMIT_GRAPH_PATHS, type CommitGraphSetting,
} from '../core/log/commit-graph';
import { gitReason } from '../core/git/delimited';
import { redactUrls } from '../core/git/redact';
import { parseDecoration } from '../core/log/refs';
import { LogModel } from '../core/log/model';
import {
  parseSignature, linkifyMessage, selectionMode, comparePair, signatureBadge,
  containedRefsArgs, parseContainedRefs, detailsArgs, parseDetails,
} from '../core/log/details';
import {
  changedFilesArgs, rangeFilesArgs, parseNameStatus, FILE_ACTIONS, commitDiffRevisions, parentDiffArgs,
} from '../core/log/files';
import { isWritableSetting, isCommitHash, pageInvocation, commitHashes, revisionChoices, sameKind, isTextFilter } from '../core/log/menu';
import { MAX_SELECTION } from '../core/log/selection';
import { containedPath } from '../core/git/containment';
import { SignatureLookup, MAX_SIGNATURE_LOOKUP, privateCodes } from '../git/signatures';
import { recheckable } from '../core/log/signature-trust';
import { message } from '../core/l10n/message';
import { commitMenuRefusal, menuOperation, menuTips } from '../core/log/commit-menu';
import { addLogMenuOwner, type LogMenuOwner } from './menu-commands';

import {
  NO_FILTERS, hasAnyFilter, filterArgs, restoredNotice, RESET_FILTERS_ACTION, textFilterError,
  grepProbeArgs, gitPattern, notReadByGit, patternRefused, type GrepSyntax, withoutDimension, onlyClears, filterChips, isHiddenRef, type LogFilters, authorSampleArgs, authorsFrom, dateBound, matchesSignature, type SignatureFilter,
} from '../core/log/filters';
import {
  GO_TO_PROMPT, resolveGoTo, navigate, HIGHLIGHTERS, SECTION_LABELS, groupForPicker, type PickerRef,
  highlightersFor, cherryArgs, parseCherry, doesNotMatchFilters, notAHash, VIEW_AND_RESET,
  type HighlighterId,
} from '../core/log/navigate';

import {
  FROM_WEBVIEW_KINDS, parseMessage,
  type CommitDetails, type FromWebview, type GraphRow, type GraphSettings, type ToWebview,
} from '../core/log/protocol';
import { LogStream, MultiStream } from './stream';
import { HostVerification } from './host-verification';
import { refuseWhenUntrusted, resolveRef } from '../git/operations';
import { PageQuestions } from '../notify/question';
import { MessageLog } from '../diagnostics';
import type { GitExecutor } from '../git/executor';
import { gitDeadlineMs, DEADLINE, logDidNotAnswer, logFilterTooSlow, logCouldNotLoad } from '../core/git/deadline';
import { read, readMigrated, folderScope } from '../settings';
import { preferCommitDate } from '../core/renamed-settings';
import { ignorePolicyArgs, policyFor, surfaceStateKey } from '../core/diff/options';
import { localise } from '../l10n';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { DiffProvider } from '../diff/content';
import { safeWindow } from '../notify/messages';
import { EXEMPT } from '../core/review/scope';
import { pageFile } from '../page-files';
import { onPageMessage } from '../views/page-focus';

/** The page's messages whose answer depends on the loaded rows (see `receive`). */
const STATE_READERS: ReadonlySet<string> = new Set([
  'select', 'requestDetails', 'invoke', 'openFileDiff', 'fileAction',
  'requestContained', 'goToRevision', 'pickRevision',
]);

/** REQ-LOG-139: the most commits a bundle's Quick Pick lists; a longer list is cut and its placeholder says so. */
const MAX_BUNDLE_CHOICES = 1_000;
/** REQ-LOG-021: where the column order and widths are kept, per workspace. */
const COLUMN_LAYOUT_KEY = 'gongjubao.log.columnLayout';
/**
 * REQ-SET-011: the settings read while a page is laid out, so a change to one reloads the rows. `preferCommitDate` is
 * the Log's and Blame's one setting, outside `gongjubao.log`.
 */
const RELOADING_SETTINGS = ['log.showAgentCheckpoints', 'preferCommitDate', 'log.collapseLinearBranches'] as const;

/**
 * REQ-LOG-008: take each linear run out of a page, leaving the commit above it pointing at the
 * run's real ancestor and carrying how many it stands for.
 *
 * The ancestor is the last hidden commit's parent, read from that commit. `linearRuns` names
 * the next row as where the run lands, and under date order the next row need not be it.
 */
function collapseRuns<T extends { hash: string; parents: string[]; refs: readonly unknown[] }>(
  commits: readonly T[],
): { shown: T[]; collapsedUnder: Map<string, number> } {
  const at = new Map(commits.map((commit, index) => [commit.hash, index]));
  const hidden = new Set<string>();
  const collapsedUnder = new Map<string, number>();
  const redirected = new Map<string, string[]>();
  for (const run of linearRuns(commits, (hash) => (commits[at.get(hash) ?? -1]?.refs.length ?? 0) > 0)) {
    const start = at.get(run.from) ?? -1;
    const swallowed = commits.slice(start + 1, start + 1 + run.hidden);
    const last = swallowed.at(-1);
    if (!last) continue;
    for (const commit of swallowed) hidden.add(commit.hash);
    collapsedUnder.set(run.from, run.hidden);
    const from = commits[start]!;
    redirected.set(run.from, [last.parents[0] ?? run.to, ...from.parents.slice(1)]);
  }
  const shown = commits
    .filter((commit) => !hidden.has(commit.hash))
    .map((commit) => (redirected.has(commit.hash) ? { ...commit, parents: redirected.get(commit.hash)! } : commit));
  return { shown, collapsedUnder };
}


/**
 * How many rows go in one message to the webview (REQ-LOG-030).
 *
 * A bound rather than a tuning knob: one message per page hit `RangeError: Invalid string
 * length` at 10 000 rows, and the failure was silent. 1 000 is comfortably inside what a
 * single `JSON.stringify` holds and is still one message for every default-sized page, so the
 * common case pays nothing for it.
 */
const ROWS_PER_MESSAGE = 1_000;

/** `workspaceState` key, suffixed with the repository root. */
const CHERRY_SOURCE_KEY = 'gongjubao.log.cherrySource';


/**
 * The commit graph (REQ-ARC-010, REQ-ARC-030, REQ-ARC-031, REQ-ARC-033).
 *
 * A `WebviewView`, because REQ-ARC-010 rules out a `TreeView` for the one reason that
 * matters: a tree cannot draw a line between two rows, and the lines are the graph.
 *
 * This class owns the extension half of the conversation and nothing about rendering.
 * Everything it sends is a `ToWebview`; everything it accepts is a `FromWebview` that
 * `parseMessage` recognised. A webview is the one place in this extension where the code
 * on the other end may be an older build of itself — VS Code restores the view with the
 * HTML it had — so unknown messages are logged and dropped rather than trusted.
 */
/**
 * How many commits the author picker samples (REQ-LOG-118).
 *
 * Measured on the 250 000-commit reference repository: 2 000 is 16 ms, **10 000 is 57 ms**,
 * 50 000 is 262 ms. Ten thousand is the knee — wide enough that anyone active appears, cheap
 * enough to open a picker with. `git shortlog -sne` is the exact answer and walks everything.
 */
const AUTHOR_SAMPLE = 10_000;

export class GraphView implements vscode.WebviewViewProvider, LogMenuOwner {
  static readonly viewId = 'gongjubao.graph';

  private view: vscode.WebviewView | undefined;
  private panel: vscode.WebviewPanel | undefined;
  /**
   * How many rows have been sent, across every page (REQ-LOG-030's incremental loading).
   *
   * Public because REQ-PERF-003's budget is stated "with the log open and fully scrolled",
   * and a test driving `requestMore` has no other way to know when there is no more.
   */
  loaded = 0;
  /**
   * Rows the webview is showing, which since REQ-LOG-118 is not `loaded`.
   *
   * Every other filter is a git argument, so what git returned *was* what the user saw. The
   * signature filter is applied to the page after it arrives, so the two part company — and
   * they must: `loaded` is the cursor `--skip` resumes from, and a page that filtered every row
   * has still been read. Anything asking "how much is on screen" wants this one.
   */
  shown = 0;

  /** REQ-TW-020: this view's visibility, for the Git/Commit link. */
  private readonly visibility = new vscode.EventEmitter<boolean>();
  readonly onDidChangeVisibility = this.visibility.event;

  /** REQ-TW-020: whether this half is on screen right now, for seeding the link. */
  get visible(): boolean {
    return this.view?.visible === true;
  }

  /** When `resolveWebviewView` ran — the start of REQ-PERF-001's window. */
  private resolvedAt: number | undefined;

  /**
   * REQ-PERF-001: view resolution to the first page of rows, in milliseconds.
   *
   * Measured here for the reason `activationMs` is measured in `activate`: the budget is
   * stated against a running view and nothing outside the host can see the moment it
   * resolved. It stops when the rows are *posted*, so it excludes the webview's own layout
   * and paint — a lower bound on what a user waits for, exactly as `activationMs` is, and
   * the remainder is what `E2E-PERF-002` sees from inside the frame.
   */
  firstPaintMs: number | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly repositories: RepositoryManager,
    private readonly diffs: DiffProvider,
    /**
     * REQ-HIS-030: open a file's history from the log's changed-files list.
     *
     * Injected rather than reached for, because `GraphView` has no business knowing what a
     * `HistoryView` is — this is the same shape as `reveal` in `registerBlame`.
     */
    /**
     * REQ-HIS-030, and REQ-PERF-012's `preserveFocus`: the log opens the diff and then
     * reveals the history, which must not take focus back off it.
     */
    private readonly showHistory: (
      uri: vscode.Uri,
      options?: { preserveFocus?: boolean },
    ) => Promise<void>,
  ) {}

  /**
   * REQ-TW-021, REQ-LOG-106: the Repositories view's selection, when there is one.
   *
   * Assigned from `activate` exactly as `ChangesView.scope` is, so there is one scope and not
   * a second model beside it. Absent — in a test that builds the view directly — means the
   * combined view, which is also the default.
   */
  scope: { roots(all: readonly string[]): readonly string[] } | undefined;

  /**
   * REQ-PERF-006: the commit index, when there is one.
   *
   * Assigned from `activate` like `scope` is. Optional by construction — `matching` answers
   * `null` whenever the index cannot answer *exactly*, and the caller then asks git, so a
   * repository with no index behaves exactly as without one.
   */
  index: {
    matchingFor(
      repository: Repository, filters: LogFilters,
    ): Promise<string[] | null>;
  } | undefined;

  /** REQ-PERF-011: repositories already offered a commit-graph in this session. */
  private readonly askedAbout = new Set<string>();

  /**
   * The repositories this log is showing (REQ-TW-021).
   *
   * Never empty when there is a repository at all: an unselected Repositories view means
   * *every* repository, because an empty log on first open is indistinguishable from a
   * broken one — REQ-TW-004's rule, and this surface is where it had never been true.
   */
  private scoped(): readonly Repository[] {
    const all = this.repositories.all;
    return repositoriesInScope(
      all, this.scope?.roots(all.map((repository) => repository.workspacePath)) ?? null);
  }

  /**
   * REQ-GIT-005: a persistent, non-modal warning while a repository the log shows is shallow,
   * in the view's header. It was written to the output channel once at activation, which
   * nobody reading the log would see.
   */
  private showShallow(): void {
    if (!this.view) return;
    // A git that did not answer outranks the shallow warning — it is why the Log is
    // empty — the Log's own step first, then a repository whose status is stalled.
    const stalled = this.failed ?? this.stalled ?? this.scoped().find((repository) => repository.stalled)?.stalled;
    const notice = stalled
      ?? (this.scoped().some((repository) => repository.state.shallow) ? localise(shallowNotice()) : '');
    // The worktree that scopes the window, first ("LOG gongjubao-api").
    this.view.description = [this.scopeName(), notice].filter(Boolean).join(' · ');
  }

  /** The name of the worktree chosen in Worktrees while it scopes the window, else empty. */
  scopeName: () => string = () => '';

  /** Says again what the header names (a worktree chosen or unchosen). */
  describe(): void {
    this.showShallow();
  }

  /** What the header says, for a test (REQ-GIT-005). */
  get notice(): string | undefined {
    return this.view?.description || undefined;
  }

  /** The repository a loaded commit came from, or the first one in scope. */
  private repositoryFor(hash: string): Repository | undefined {
    const root = this.commits.rootOf(hash);
    const scoped = this.scoped();
    return scoped.find((repository) => repository.root === root) ?? scoped[0];
  }

  /** The questions over the page (REQ-NTF-021). */
  readonly questions = new PageQuestions({
    visible: () => (this.view ?? this.panel)?.visible === true,
    post: (message) => void (this.view ?? this.panel)?.webview.postMessage(message),
    focus: () => (this.view ? this.view.show(false) : this.panel?.reveal(undefined, false)),
  });

  resolveWebviewView(view: vscode.WebviewView): void {
    this.questions.gone();
    this.resolvedAt = performance.now();
    this.view = view;
    this.pageLive = false;
    view.webview.options = {
      enableScripts: true,
      // REQ-ARC-030: the webview may read from the build output and nowhere else. Without
      // this it can load any file in the workspace, which for a repository someone else
      // wrote is the whole attack.
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')],
    };
    this.restoreFilters();
    view.webview.html = this.html(view.webview);

    onPageMessage(view, (raw: unknown) => {
      if (this.questions.takes(raw)) return;
      const message = parseMessage(raw, FROM_WEBVIEW_KINDS);
      if (!message) {
        console.warn('gongjubao: discarded an unrecognised webview message');
        return;
      }
      void this.receive(message as FromWebview);
    });

    view.onDidChangeVisibility(() => {
      // REQ-TW-020 links the Git and Commit containers, and needs this half's visibility.
      // The `WebviewView` itself is private and only exists between resolve and dispose,
      // so the event is republished rather than the view handed out.
      this.visibility.fire(view.visible);
      // REQ-ARC-033 deliberately does *not* set `retainContextWhenHidden`: it holds the
      // whole DOM in memory, and for a long history that is expensive. The webview keeps
      // its own scroll and selection through `setState`; its rows come back with the `ready`
      // the new page posts, which paints the cached page and reloads (REQ-LOG-120).
      // IT-PERF-116: no reload here as well. It ran beside that one, so every
      // show ran `git log` twice and drew the page three times (1.5 s more on `large`).
      if (view.visible) return;
      this.pageLive = false;
      this.questions.gone();
    });

    // REQ-GIT-011's acceptance names three surfaces: "a `git commit` run in an external
    // terminal updates **the log**, the status bar branch widget, and the commit view
    // within 2 s without user action". The changes tree and the status bar both subscribe
    // to this event; the log never did, so it was the one surface of the three that did
    // not update. Measured before the fix: the branch widget went `main` → `probe` inside
    // 2s while the log still showed one row after twenty, and reopening the view showed
    // all four commits — so the state was right and only the view had not been told.
    //
    // Refreshed only while visible, because the new page's `ready` reloads on the way back
    // in and REQ-ARC-033 keeps no hidden context to update.
    const watching = this.repositories.onDidChange(() => {
      this.showShallow();
      // The menu's Push reads the tips from the page, so they follow the state (sent when they change).
      this.sendTips();
      if (!this.view?.visible) return;
      // **Only when the rows could have moved.** The event fires on any difference in the
      // published state, and most differences are `status.entries` — every save changes that,
      // and it cannot move a row of history. A reload re-pages from `skip=0`, which is
      // 1.2-1.4 s of `git log` on a large repository and discards everything the user had
      // scrolled to; see `historyCouldHaveChanged` for the trace that made this a gate.
      if (!historyCouldHaveChanged(this.drawnAgainst, historySignals(this.scoped()))) return;
      // `reload`, not `refresh`: this event *is* the end of a rescan, and rescanning again
      // in response to one is 2 553 ms of work to learn what we were just told. Quiet: the Log did not ask.
      void this.reload({ quiet: true });
    });

    const withheld = this.repositories.onDidChangeWithheld(() => void this.reload({ quiet: true }));
    const refs = this.repositories.onDidChangeRefs(() => this.refsMoved());
    // REQ-SET-011: a Log setting reaches the open Log at once. The ones the host lays the rows out by
    // (REQ-LOG-136: which refs are walked) reload them, which sends the settings too; the others are only sent.
    const agentRefs = vscode.workspace.onDidChangeConfiguration((event) => {
      if ((!event.affectsConfiguration('gongjubao.log') && !event.affectsConfiguration('gongjubao.preferCommitDate')) || !this.view) return;
      // A write of the Log's own (a toggle, the column header) sends or reloads itself; answering it here too sent the
      // settings twice and laid the rows out twice.
      if ([...this.written].some((key) => event.affectsConfiguration(`gongjubao.log.${key}`))) return;
      if (RELOADING_SETTINGS.some((key) => event.affectsConfiguration(`gongjubao.${key}`))) {
        if (this.view.visible) void this.reload({ quiet: true });
      } else {
        this.send({ kind: 'settings', settings: this.settings() });
      }
    });

    const owner = addLogMenuOwner(this);
    view.onDidDispose(() => {
      owner.dispose();
      withheld.dispose();
      refs.dispose();
      agentRefs.dispose();
      watching.dispose();
      this.closeStream();
      this.view = undefined;
      this.questions.gone();
    });
  }

  /**
   * The page.
   *
   * A fresh nonce every load, which is REQ-ARC-030's acceptance: a nonce that persists
   * across loads is one an injected script can be written against.
   */
  private html(webview: vscode.Webview): string {
    const nonce = createNonce();
    const asset = (file: string) => pageFile(this.context.extensionUri, file);

    return webviewDocument({ cspSource: webview.cspSource, nonce, title: 'Git Graph', style: asset('webview.css'), viewport: true }, `<!-- REQ-A11Y-003: the graph is exposed as a grid. The rows already carried role="row",
     which announces nothing without a grid or table ancestor — an invalid ARIA tree
     rather than a partial one. The canvas is decorative: every lane it draws is also
     described in its row's accessible name, so it is hidden rather than announced as
     an unlabelled image. -->
<!-- REQ-LOG-113: the #panes wrapper exists so the filter toolbar has a row of its own.
     The scroller and the details pane are positioned against it rather than against the
     body, which is what used to draw them over the toolbar and leave the filter input
     visible but unclickable. No backticks in here: this is inside a template literal. -->
<div id="panes"><div id="columns" role="toolbar" aria-label="Columns"></div><div id="scroller" role="grid" aria-multiselectable="true" aria-label="Git log" aria-rowcount="0"><canvas id="lanes" aria-hidden="true"></canvas><div id="spacer" role="rowgroup"></div></div><div id="graph-scroll" hidden><div id="graph-scroll-spacer"></div></div></div>
${inlineScript(nonce, asset('webview.js'))}`);
  }

  /**
   * Post to whichever surface is showing.
   *
   * The rejection is **handled**, and that is a fix rather than tidiness: `postMessage`
   * returns a promise that rejects when the message cannot be serialised, and a `void`ed
   * one arrives as *"rejected promise not handled within 1 second: RangeError: Invalid string
   * length"* with no indication of which message, on a surface that simply stops updating.
   * Naming the message and its size is the difference between a defect somebody can find and
   * one they cannot.
   */
  /** The last message each way, for Dump Diagnostics. */
  private readonly messages = new MessageLog();
  /** The running chain step's deadline; the Log's own reads stop with it. */
  // The executor's own options type, which it does not export.

  private stepSignal: AbortSignal | undefined;
  /** Set when a step did not finish in time, for the header; cleared by one that does. */
  private stalled: string | undefined;

  /**
   * The executor, with the running step's deadline on every read the Log makes. A mutating
   * command is never given it: a cherry-pick stopped half-way is worse than one that is slow.
   */
  private readonly git: Pick<GitExecutor, 'run' | 'text' | 'records'> = {
    run: (args, options) => this.repositories.git.run(args, this.bounded(options)),
    text: (args, options) => this.repositories.git.text(args, this.bounded(options)),
    records: (args, options) => this.repositories.git.records(args, this.bounded(options)),
  };

  private bounded<T extends { intent?: string; signal?: AbortSignal }>(options: T): T {
    if (options.intent === 'mutate' || options.signal || !this.stepSignal) return options;
    return { ...options, signal: this.stepSignal };
  }
  /** Tasks in the work chain (`inOrder`), and when the one running now began. */
  private chainDepth = 0;
  private chainStartedAt: number | undefined;
  private lastBusy = false;

  /** Dump Diagnostics: what the Log is doing and what it waits on. */
  diagnostics(): unknown {
    const now = Date.now();
    return {
      resolved: this.view !== undefined || this.panel !== undefined,
      visible: this.view?.visible ?? null,
      pageLive: this.pageLive,
      pendingReveal: this.pendingReveal?.hash ?? null,
      loaded: this.loaded,
      shown: this.shown,
      busy: this.lastBusy,
      stalled: this.stalled ?? null,
      failed: this.failed ?? null,
      paging: this.paging,
      reloadQueued: this.reloadQueued,
      workChain: { depth: this.chainDepth, currentMs: this.chainStartedAt === undefined ? null : now - this.chainStartedAt },
      stream: this.stream?.report() ?? null,
      multiStream: this.multiStream?.report() ?? null,
      messages: this.messages.report(),
    };
  }

  private send(message: ToWebview): void {
    this.messages.sent(message);
    if (message.kind === 'busy') this.lastBusy = message.busy;
    void (this.view ?? this.panel)?.webview.postMessage(message).then(undefined, (error: unknown) => {
      const rows = (message as { rows?: readonly unknown[] }).rows?.length ?? 0;
      console.error(`gongjubao: could not post ${message.kind} with ${rows} rows`, error);
    });
  }

  /** Whether a page requested by the webview is still being loaded; see `requestMore`. */
  private paging = false;

  /**
   * REQ-LOG-119: what the hosting service says, asked after the rows are on screen.
   *
   * One per view rather than one per window, and the ceiling is stated: a detached log tab
   * keeps its own answers and its own request budget, so the rare case of two logs open on one
   * repository asks twice. Sharing it would mean threading it through the panel's constructor
   * for a saving of ten requests.
   */
  private host: HostVerification | undefined;

  private get hostVerification(): HostVerification {
    this.host ??= new HostVerification(this.repositories);
    return this.host;
  }

  /**
   * Everything that draws a page runs one at a time, in order (REQ-LOG-100).
   *
   * **A reload landing in the middle of a page is what stopped the log at 1 000 rows.** Both
   * `reload` and `requestMore` reach `load`, and they were free to overlap: a rescan — and on
   * a large repository they arrive in bursts — set `loaded` back to 0 and sent a `graph`,
   * which *replaces* the webview's rows, while a `skip=500` page was still in git. The page
   * then appended onto the replaced set and set `loaded` to a cursor that no longer described
   * it. Traced on the 250 000-commit reference repository, the webview oscillated 500 → 1 000
   * → 500 → 1 000 for as long as it was scrolled: every page appended was undone by the
   * reload behind it, and the log could never grow past its second page. That is
   * `E2E-PERF-002`'s "the log loaded 1 000 rows, not the whole history".
   *
   * A queue rather than a lock, because both callers must still happen — a dropped reload
   * leaves the view showing history that has changed. The cursor is read *inside* the queued
   * work, so a page always resumes from where the work in front of it actually finished.
   */
  private work: Promise<void> = Promise.resolve();

  /**
   * A commit to select once the page has drawn its first rows. A reveal can arrive
   * before the webview exists (Show Commit Details opens the Log and asks in the same breath),
   * and a `selection` posted to a page that is not listening yet is lost.
   */
  private pendingReveal: { root: string; hash: string } | undefined;
  /** Whether the page has said `ready` and its first page is loaded; false while it is hidden. */
  private pageLive = false;

  /** Whether a reload is already waiting its turn; a burst of rescans is one reload. */
  private reloadQueued = false;
  /** Whether the queued reload draws without `busy` (`reload`'s `quiet`). */
  private queuedQuiet = false;

  /**
   * The repository state the drawn page was drawn against.
   *
   * `undefined` until the first page, which is what makes the first change event always
   * reload — at that point the view has nothing to compare and nothing to lose.
   */
  private drawnAgainst: readonly HistorySignal[] | undefined;

  /**
   * The last first page drawn, so reopening the view paints before git answers (REQ-LOG-120).
   *
   * REQ-ARC-033 deliberately does not set `retainContextWhenHidden` — it holds the whole DOM
   * for a long history — so the webview is torn down every time the view is hidden and its
   * script starts again with nothing. The rows, though, are still here.
   *
   * `scope` is what it was drawn for: with a different repository in scope the cached page is
   * about somebody else's history, and a wrong answer shown instantly is worse than a right
   * one shown in a second.
   *
   * Capped at one message's worth. The whole point is the *first* screen, `reload` replaces it
   * within the second, and REQ-PERF-003's memory budget is not spent holding a second copy of
   * a 25 000-row page.
   */
  /** The first slice of the last first page, packed (`packEdges`) as it was sent. */
  private lastPage: { rows: readonly GraphRow[]; width: number; scope: string } | undefined;

  /** The roots the cached page was drawn for, in scope order. */
  private scopeKey(): string {
    return this.scoped().map((repository) => repository.root).join('\n');
  }

  private inOrder(run: () => Promise<void>): Promise<void> {
    this.chainDepth += 1;
    const timed = async () => {
      this.chainStartedAt = Date.now();
      // One step that never ends held every later reload behind it, the Log busy
      // and empty for good. At the deadline its reads are stopped (they resolve cancelled),
      // its parked stream closed, the header says so, and the chain moves on.
      const controller = new AbortController();
      this.stepSignal = controller.signal;
      const deadline = setTimeout(() => {
        controller.abort(DEADLINE);
        this.closeStream();
        this.stalled = localise(this.regexFilter() ? logFilterTooSlow() : logDidNotAnswer());
        this.send({ kind: 'busy', busy: false });
        this.showShallow();
      }, gitDeadlineMs());
      try {
        await run();
        if (!controller.signal.aborted && this.stalled !== undefined) {
          this.stalled = undefined;
          this.showShallow();
        }
      } finally {
        clearTimeout(deadline);
        if (this.stepSignal === controller.signal) this.stepSignal = undefined;
        this.chainDepth -= 1;
        this.chainStartedAt = undefined;
      }
    };
    // `then(run, run)` rather than `finally`: one page failing must not stop the next.
    const next = this.work.then(timed, timed);
    this.work = next;
    return next;
  }

  /**
   * The commits the webview has selected, in the order they were selected (REQ-LOG-116).
   *
   * Kept here because the commands that act on several commits need it: `invoke` arrives with one hash, and the
   * page tells us which rows are highlighted only through `select`.
   */
  private selection: readonly string[] = [];

  /**
   * The webview's half of the protocol.
   *
   * Public, and only for tier 2: the budgets in REQ-PERF-003 and REQ-PERF-006 are stated
   * against scrolling and filtering, both of which reach the extension as one of these
   * messages and neither of which a test outside the frame can post. Calling it is
   * therefore the real path rather than a shortcut past it — the same function
   * `onDidReceiveMessage` calls, with the same message a webview sends.
   */
  async receive(message: FromWebview): Promise<void> {
    this.messages.received(message);
    // What a click asks about — a menu's enablement, the details, the commit a command acts
    // on — is answered from the rows and the branch set a reload is replacing. Waiting for it
    // costs nothing when nothing is loading, and since reloads also read the incoming commits
    // the window was long enough to show: E2E-RWR-040 found Rebase disabled on a commit of a
    // branch checked out a moment before, read against the old branch.
    if (STATE_READERS.has(message.kind)) await this.work;
    switch (message.kind) {
      case 'ready':
        // REQ-LOG-120: the page this view last drew, at once, with `busy` set so the webview
        // says it is being refreshed. `more: false` because the paging cursor is 0 again —
        // the webview must not ask for a second page against a position this page is not at.
        if (this.lastPage && this.lastPage.scope === this.scopeKey()) {
          this.send({ kind: 'graph', rows: this.lastPage.rows, width: this.lastPage.width, more: false });
          this.send({ kind: 'busy', busy: true });
        }
        // First paint (REQ-PERF-001). `reload`, because discovery has already run at
        // activation and a rescan here is two thirds of the budget spent re-learning it.
        await this.reload();
        // A new page holds no tips yet.
        this.sentTips = '';
        this.sendTips();
        this.pageLive = true;
        if (this.pendingReveal) {
          const { root, hash } = this.pendingReveal;
          this.pendingReveal = undefined;
          await this.select(root, hash);
        }
        return;
      case 'requestMore':
        // **One page at a time, and the log was not doing that.** `render()` in the webview
        // posts `requestMore` whenever the last drawn row is within `OVERSCAN` of the end,
        // and it renders on scroll, on resize, on a theme change and on every page that
        // arrives — so several requests can be in flight at once. Each one read `this.loaded`,
        // which is only updated when `load` finishes, so they all asked for the **same page**
        // and the webview appended it once per answer.
        //
        // Found by `E2E-PERF-002`, which loads the whole of the 250 000-commit reference
        // repository through the real webview and reads `aria-rowcount` back: **476 500 rows
        // in a repository with 250 000 commits**. The first run of the same test reported
        // exactly 250 000, which is what a race looks like from outside — and what a user
        // sees is duplicated commits appearing as they scroll a large log.
        //
        // The guard is here rather than in the webview because a webview message is not
        // trusted input: a flag over there would fix the client that is asking twice, and
        // this fixes the answer whoever asks.
        if (this.paging) return;
        this.paging = true;
        try {
          // The cursor is read when the turn comes, not now: a reload in front of this one
          // resets it, and asking for the page this request was posted about would re-fetch
          // commits the webview no longer holds.
          await this.inOrder(() => this.load(this.loaded));
        } finally {
          this.paging = false;
        }
        return;
      case 'select': {
        // REQ-LOG-116: a list now, and the extension keeps it for `invoke` and the palette's commands.
        // Shape-checked and bounded here rather than trusted: a webview message is untrusted
        // input (REQ-ARC-030), and this one now carries an array a page could make any size.
        const hashes = commitHashes(message.hashes, MAX_SELECTION);
        this.selection = hashes;
        // The lead row is the selected commit for everything that acts on one (Go To
        // Parent/Child, the commands that fall back to "the Log's selection"). Set on
        // a click too, not only by navigation, or they read nothing, or a stale commit.
        // An empty list clears it: Escape empties the selection
        // (REQ-LOG-110), and the palette's rewriting commands then acted on the commit cleared.
        this.selected = hashes[0] ?? null;
        this.send({ kind: 'details', details: await this.detailsWhileWaiting(hashes) });
        return;
      }
      case 'requestDetails':
        // Shape-checked like `select`; `details` filters too, but the waiting key is built first.
        this.send({ kind: 'details', details: await this.detailsWhileWaiting(commitHashes(message.hashes, MAX_SELECTION)) });
        return;
      case 'goToRevision':
        // REQ-LOG-052: a hash in a commit message, followed. Only a hash: the message is the
        // commit author's text, and a revision expression in it is not to be evaluated.
        if (isCommitHash(message.revision)) await this.goToRef(message.revision);
        return;
      case 'pickRevision': {
        // REQ-LOG-139: *Show N more…* of a bundle's menu; only commit hashes are read, the subjects are labels.
        const total = Array.isArray(message.revisions) ? message.revisions.length : 0;
        const picked = await vscode.window.showQuickPick(revisionChoices(message.revisions, MAX_BUNDLE_CHOICES), {
          placeHolder: total > MAX_BUNDLE_CHOICES
            ? vscode.l10n.t('Select a commit to go to (first {0} of {1})', MAX_BUNDLE_CHOICES.toLocaleString(), total.toLocaleString())
            : vscode.l10n.t('Select a commit to go to'),
        });
        if (picked) await this.goToRef(picked.hash);
        return;
      }
      case 'requestSignatures':
        // REQ-ARC-031: a restored older page may send anything; only hashes are read.
        await this.lookUpSignatures(commitHashes(message.hashes, MAX_SIGNATURE_LOOKUP));
        return;
      case 'requestContained': {
        // REQ-LOG-051: on demand, for the one commit the pane is showing.
        if (!isCommitHash(message.hash)) return;
        const repository = this.repositoryFor(message.hash);
        if (!repository) return;
        const listed = await this.git.text(containedRefsArgs(message.hash), { cwd: repository.root });
        this.send({ kind: 'contained', hash: message.hash, refs: parseContainedRefs(listed) });
        return;
      }
      case 'copy':
        // REQ-LOG-107: the pane shows the short form and hands over the long one. Bounded,
        // because a webview message is not trusted input and the clipboard is shared with
        // everything else the user is doing.
        if (typeof message.text === 'string' && message.text.length <= 4096) {
          await vscode.env.clipboard.writeText(message.text);
          void vscode.window.setStatusBarMessage(vscode.l10n.t('Copied'), 2000);
        }
        return;
      case 'openFileDiff': {
        // REQ-LOG-105: the log's diff is this commit against its parent — never the
        // working tree against the index, which is what `gongjubao.showDiff` means and
        // why reusing it showed an empty diff for an unmodified file.
        if (!isCommitHash(message.hash)) return;
        const contained = containedPath(message.path);
        const repository = this.repositoryFor(message.hash);
        if (!contained || !repository) return;
        // REQ-LOG-062: a file under one parent's section is diffed against that parent.
        const parents = this.commits.parentsOf(message.hash);
        const chosen = typeof message.parent === 'number' && Number.isInteger(message.parent)
          ? parents[message.parent - 1] : undefined;
        const { left, right } = chosen
          ? { left: chosen, right: message.hash }
          : commitDiffRevisions(message.hash, parents, repository.formats.object);
        /**
         * **The diff first, and the history after it** (REQ-PERF-012).
         *
         * This was the other way round, and the comment here justified it on focus:
         * `HistoryView.show` ended by focusing its view, so doing it afterwards would take
         * focus off the diff. The reasoning was right and the cost was not measured — on
         * `torvalds/linux`, selecting `MAINTAINERS` under a commit made a **12 ms** diff wait
         * for a **17 658 ms** history walk.
         *
         * Both are satisfied now: the diff opens first, and the history reveals with
         * `preserveFocus` so it never takes focus back. It is deliberately **not awaited** —
         * the user asked for a diff, and nothing about that click should be able to block on
         * a walk of the whole repository.
         */
        await this.diffs.openDiff({
          repositoryRoot: repository.root,
          path: contained,
          left: { kind: 'commit', rev: left },
          right: { kind: 'commit', rev: right },
          focus: true,
        });
        void this.showHistory(
          vscode.Uri.file(`${repository.root}/${contained}`), { preserveFocus: true },
        );
        return;
      }
      case 'fileAction': {
        // REQ-LOG-061: the pane's per-file actions are commands, like every other action
        // in this extension, so there is one implementation of each.
        //
        // Checked against the declared set rather than interpolated. A webview message is
        // not trusted input — REQ-ARC-031 contemplates a webview restored from an older
        // build posting messages this one never wrote — and without this check any
        // `gongjubao.*` command is reachable with arguments of the sender's choosing.
        const known = FILE_ACTIONS.some((action) => action.id === message.action);
        if (!known || !isCommitHash(message.hash)) {
          console.warn(`gongjubao: refused a file action from the webview: ${String(message.action)}`);
          return;
        }
        // Most file actions take `(hash, path)`. Two do not, and handing them that pair is how
        // Show History threw in `pathOf` and Annotate did nothing: Show
        // History takes the file's Uri, and Annotate acts on the active text editor.
        const repository = this.repositoryFor(message.hash);
        const contained = containedPath(message.path);
        // webharden: every action, not only these two, gets a path inside the repository.
        if (contained === null) {
          console.warn(`gongjubao: refused a file action from the webview for a path outside the repository`);
          return;
        }
        // The menu hides these for a file the commit deleted; one gone from the working tree since is
        // refused at the click, with the reason the drawn menu's disabled item gave. Blame Revision opens the
        // working file first, as the History's does, so it needs it too.
        if ((message.action === 'compareWithLocal' || message.action === 'revertFile' || message.action === 'annotate') && repository
          && !existsSync(join(repository.root, contained))) {
          const title = FILE_ACTIONS.find((action) => action.id === message.action)?.title ?? message.action;
          void safeWindow.showWarningMessage(message.action === 'revertFile'
            ? vscode.l10n.t('{0} was not started: {1} is not in the working tree. Nothing was changed.', title, contained)
            : vscode.l10n.t('{0} was not started: {1} is not in the working tree.', title, contained));
          return;
        }
        // Blame Revision and Save Patch for This File… are the History's, with its arguments: the
        // file as of the commit beside the working file (opened first, `annotateRevision` acts on an editor), and the
        // commit's change to this file only.
        if (message.action === 'showHistory' || message.action === 'annotate' || message.action === 'createPatch') {
          if (!repository) return;
          const file = vscode.Uri.file(`${repository.root}/${contained}`);
          if (message.action === 'showHistory') {
            await vscode.commands.executeCommand('gongjubao.showHistory', file, message.hash);
          } else if (message.action === 'annotate') {
            await vscode.window.showTextDocument(file, { preview: true });
            await vscode.commands.executeCommand('gongjubao.annotateRevision', file.toString(), message.hash);
          } else {
            await vscode.commands.executeCommand('gongjubao.saveCommitPatch', message.hash, file.toString());
          }
          return;
        }
        await vscode.commands.executeCommand(`gongjubao.${message.action}`, message.hash, contained, this.questions);
        return;
      }
      case 'invoke':
        // REQ-CMD-012: the webview's menus run the same commands the native ones do — and
        // *only* those. Handed straight to `executeCommand`, `message.command` would reach
        // any command in the window, other extensions' included.
        //
        // `other` is the second selected commit (REQ-DIF-042). Checked as a hash like the
        // first, because "a second argument the sender chose" is exactly what the first
        // check exists to refuse.
        // REQ-LOG-121: which command and which arguments is `invocationFor`'s decision, in
        // the pure layer, because the version that lived here checked a *ref name* against
        // `isCommitHash` and refused every chip action — a defect no tier could reach.
        // The page posts this only for Compare Versions; every other row runs from
        // VS Code's menu, behind the click-time refusal, so nothing else is accepted here.
        const invocation = pageInvocation(message, this.selection);
        if (!invocation) {
          console.warn(`gongjubao: refused a command from the webview: ${String(message.command)}`);
          return;
        }
        await vscode.commands.executeCommand(invocation.command, ...invocation.args);
        return;
      case 'setSetting':
        // Only the view's own toggles. Without this, any key could be written under
        // `gongjubao.log` and left in the user's global configuration for ever.
        if (!isWritableSetting(message.name)) {
          console.warn(`gongjubao: refused a setting write from the webview: ${String(message.name)}`);
          return;
        }
        {
          const configuration = vscode.workspace.getConfiguration('gongjubao.log');
          // And only a value of the setting's own kind.
          if (!sameKind(message.value, configuration.inspect(message.name)?.defaultValue)) {
            console.warn(`gongjubao: refused a ${typeof message.value} for log.${message.name} from the webview`);
            return;
          }
          await this.writing(message.name, () => configuration.update(message.name, message.value, vscode.ConfigurationTarget.Global));
        }
        if ((RELOADING_SETTINGS as readonly string[]).includes(`log.${message.name}`)) await this.reload({ quiet: true });
        else this.send({ kind: 'settings', settings: this.settings() });
        return;
      case 'toggleColumn': {
        // REQ-LOG-020: one column at a time, through `toggleColumn`, which never hides Subject
        // and drops anything that is not a column. Written where the user's value lives, so a
        // workspace that set its own is not overruled by a global write it would then ignore.
        if (!isHideable(message.column)) return;
        const hidden = toggleColumn(read<string[]>('log.hiddenColumns') ?? [], message.column);
        const config = vscode.workspace.getConfiguration('gongjubao.log');
        const inWorkspace = config.inspect('hiddenColumns')?.workspaceValue !== undefined;
        // The workspace's value hides the user's: written there, the click would do nothing.
        if (inWorkspace && refuseWhenUntrusted('Changing a workspace setting')) return;
        const target = inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
        await this.writing('hiddenColumns', () => config.update('hiddenColumns', hidden, target));
        this.send({ kind: 'settings', settings: this.settings() });
        return;
      }
      case 'setColumnLayout':
        // REQ-LOG-021: per workspace, and normalised before it is stored as well as after it
        // is read — a webview message is not trusted input.
        await this.context.workspaceState.update(COLUMN_LAYOUT_KEY,
          normaliseLayout(typeof message.layout === 'object' && message.layout !== null
            ? message.layout as Partial<ColumnLayout> : undefined));
        this.send({ kind: 'settings', settings: this.settings() });
        return;
      case 'setFilterText': {
        // Three fields of their own types, or nothing (a restored older page).
        if (!isTextFilter(message)) return;
        // REQ-LOG-031: an invalid pattern is reported inline and the results stay put.
        const error = textFilterError(message.text, message.regex);
        if (error) {
          this.send({ kind: 'error', message: error });
          return;
        }
        await this.setFilters({
          ...this.filters, text: message.text, regex: message.regex, matchCase: message.matchCase,
        });
        return;
      }
      case 'removeFilter':
        await this.setFilters(withoutDimension(this.filters, message.dimension as 'text'));
        return;
      case 'resetFilters':
        await this.resetFilters();
        return;
      case 'trustWithheld':
        await vscode.commands.executeCommand('gongjubao.trustWithheld');
        return;
      case 'log':
        console.log(`gongjubao graph: ${message.message}`);
        return;
    }
  }

  /** LogMenuOwner: the sidebar's Log or a tab's (REQ-LOG-035). */
  get webviewId(): string {
    return this.panel ? 'gongjubao.graphTab' : GraphView.viewId;
  }

  owns(hash: string): boolean {
    return this.commits.rootOf(hash) !== undefined;
  }

  /**
   * Why a menu item clicked on `hash` cannot run, asked of git at the click (REQ-LOG-091).
   *
   * Asked then, not read from the last refresh: right after a checkout the status and the highlighters' rev-list
   * can still describe the branch before it, and every rewrite on the new branch's commits was refused as "not on
   * the current branch" or "protected" (E2E-RWR-040, in full tier-3 runs). Two cheap reads per click.
   */
  async refusal(command: string, hash: string, selectionCount: number): Promise<string | null> {
    const repository = this.repositoryFor(hash);
    const root = repository?.root;
    const head = root === undefined ? null
      : (await this.git.text(['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: root })).trim() || null;
    const onCurrentBranch = root === undefined ? true
      : (await this.git.run(['merge-base', '--is-ancestor', '--end-of-options', hash, 'HEAD'], { cwd: root })).exitCode === 0;
    // REQ-LOG-131: the branch's newest commit, and whether its upstream has it (no upstream: unpublished).
    let tip: 'unpushed' | 'unpublished' | 'pushed' | null = null;
    if (root !== undefined && head !== null
      && (await this.git.text(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root })).trim() === hash) {
      const upstream = (await this.git.run(['rev-parse', '--verify', '-q', '@{upstream}'], { cwd: root })).exitCode === 0;
      tip = !upstream ? 'unpublished' : (await this.git.run(['merge-base', '--is-ancestor', '--end-of-options', hash, '@{upstream}'], { cwd: root })).exitCode === 0
        ? 'pushed' : 'unpushed';
    }
    const reason = commitMenuRefusal(command, {
      selectionCount,
      parents: this.commits.parentsOf(hash),
      onCurrentBranch,
      operation: menuOperation(repository?.state.operation),
      available: this.availableCommands,
      // REQ-RWR-060: the guard needs these to answer. `pushed` stays false rather than guessed: the runtime guard
      // probes it at the point of use, where one answer is worth the walk.
      branch: head,
      pushed: false,
      protectedPatterns: read<string[]>('protectedBranches', root === undefined ? undefined : vscode.Uri.file(root)) ?? [],
      abbreviated: hash.slice(0, 8),
      tip,
    });
    return reason === null ? null : localise(reason);
  }

  /** REQ-LOG-131: each branch's tip and whether its upstream has it, for the rows' menu context. */
  private sendTips(): void {
    // Only when they changed; most state changes are the working tree's.
    const tips = menuTips(this.repositories.all);
    const key = tips.map((tip) => tip.join(' ')).join('\n');
    if (key === this.sentTips) return;
    this.sentTips = key;
    this.send({ kind: 'tips', tips });
  }

  /** The tips last sent, so an unchanged set is not sent again; cleared when a page loads. */
  private sentTips = '';

  private async refreshAvailableActions(): Promise<void> {
    const commands = new Set(await vscode.commands.getCommands(true));
    // The menu's rows are full ids, not suffixes, and cover the ref-chip sets too.
    this.availableCommands = new Set([...commands].filter((id) => id.startsWith('gongjubao.')));
  }

  private availableCommands: ReadonlySet<string> = new Set();

  /** The `gongjubao.log.*` keys the Log is writing now, which its configuration listener leaves to the writer. */
  private readonly written = new Set<string>();

  private async writing(key: string, write: () => Thenable<void>): Promise<void> {
    this.written.add(key);
    try {
      await write();
    } finally {
      this.written.delete(key);
    }
  }

  /** REQ-TW-005: the repositories' names and colours, only when the workspace has more than one. */
  private rootNames(): GraphSettings['repositories'] {
    const all = this.repositories.all;
    return shouldShowIdentity(all.map((repository) => repository.root))
      ? all.map(({ root, identity }) => ({ root, label: identity.label, slot: identity.slot })) : [];
  }

  private settings(): GraphSettings {
    return {
      compactReferences: read<boolean>('log.compactReferences') ?? false,
      showTagNames: read<boolean>('log.showTagNames') ?? true,
      compactGraph: read<boolean>('log.compactGraph') ?? true,
      repositories: this.rootNames(),
      // One setting for the Log and Blame; the Log's old `log.preferCommitDate` while it is unset.
      preferCommitDate: readMigrated<boolean>('preferCommitDate', preferCommitDate('log.preferCommitDate')),
      order: 'date',
      firstParentOnly: false,
      noMerges: false,
      hiddenColumns: read<string[]>('log.hiddenColumns') ?? [],
      collapseLinearBranches: read<boolean>('log.collapseLinearBranches') ?? false,
      columnLayout: normaliseLayout(this.context.workspaceState.get<Partial<ColumnLayout>>(COLUMN_LAYOUT_KEY)),
      dateFormat: read<string>('log.dateFormat') ?? 'absolute',
      groupChangedFiles: read<string>('log.groupChangedFiles') ?? 'directory',
      previewLocation: read<string>('log.diffPreview.location') ?? 'right',
      signatureTint: read<boolean>('log.signatureTint') ?? false,
      hostVerification: read<string>('log.hostVerification') === 'github',
    };
  }

  /**
   * One commit's details (REQ-LOG-050…053).
   *
   * Fetched on selection rather than per row. `--contains` in particular walks history
   * from every ref, which REQ-LOG-051 is explicit must not happen for every row.
   */
  /**
   * REQ-NTF-013: `details`, with the wait around it reported to the pane.
   *
   * Wrapped rather than folded into `details` so that every caller gets it — `select`,
   * `requestDetails` and anything added later — without each remembering to. The git work behind the pane is 3 ms, so a wait of
   * seconds is something else entirely, and without this the pane says nothing throughout.
   */
  private async detailsWhileWaiting(hashes: readonly string[]): Promise<CommitDetails | null> {
    const key = `details:${hashes.join(',')}`;
    this.send({ kind: 'waiting', waiting: true, key });
    try {
      return await this.details(hashes);
    } finally {
      this.send({ kind: 'waiting', waiting: false, key });
    }
  }

  private async details(hashes: readonly string[]): Promise<CommitDetails | null> {
    const repository = this.repositoryFor(hashes[0] ?? '');
    // Every hash here came from a webview message. `--end-of-options` stops one being read
    // as a flag, but not as a revision *expression* — `HEAD@{1}` and `main^{/regex}` are
    // both meaningful to git, and both would quietly show details for a different commit
    // than the one the pane claims to be describing.
    const mode = selectionMode(hashes.filter(isCommitHash));
    if (!repository || mode.kind === 'none') return null;

    const primary = mode.kind === 'single' ? mode.hash
      : mode.kind === 'compare' ? mode.right
      : (mode.hashes[0] as string);

    let record = parseDetails(await this.git.text(detailsArgs(primary), { cwd: repository.root }));
    // REQ-LOG-137: what the user's own keyring could not check, asked again with the private one.
    if (record && recheckable(record.code) && this.repositories.git.hasPrivateKeyring()) {
      record = parseDetails(await this.git.text(detailsArgs(primary), { cwd: repository.root, privateKeyring: true })) ?? record;
    }
    if (!record) return null;
    const message = record.body.trimEnd();

    // REQ-LOG-053: with more than two selected the pane shows the union of their files.
    // REQ-LOG-117: with **exactly** two, it shows what differs *between* them, which is a
    // different question and until WP-5.23 got the wrong answer — the list came from the
    // right-hand commit alone, so two selected commits showed one commit's files.
    const seen = new Map<string, { status: string; path: string; from?: string }>();
    const pair = comparePair(mode, this.commits);
    if (pair) {
      const listed = await this.git.text(
        rangeFilesArgs(pair.left, pair.right, this.ignoreArgs()), { cwd: repository.root });
      for (const file of parseNameStatus(listed)) seen.set(file.path, file);
    } else {
      for (const hash of mode.kind === 'many' ? mode.hashes : [primary]) {
        const listed = await this.git.text(changedFilesArgs(hash, this.ignoreArgs()), { cwd: repository.root });
        for (const file of parseNameStatus(listed)) seen.set(file.path, file);
      }
    }

    // A settings file can hold any JSON there; only a string is a pattern.
    const issuePattern = (): string => { const value = read<unknown>('log.issuePattern', folderScope(repository)); return typeof value === 'string' ? value : ''; };
    return {
      hash: record.hash,
      abbreviated: record.abbreviated,
      message,
      author: { name: record.author, email: record.authorEmail, date: record.authorDate },
      committer: { name: record.committer, email: record.committerEmail, date: record.commitDate },
      signature: parseSignature(record.code, record.signer, record.key),
      root: repository.identity.label,
      files: [...seen.values()],
      // REQ-LOG-052: drawn by the pane — hashes go to the commit, issue ids to their URL.
      links: linkifyMessage(message, {
        issuePattern: issuePattern(),
        issueUrl: read<string>('log.issueUrl', folderScope(repository)) ?? '',
        match: issueMatches,
        onTimeout: () => this.issuePatternTooSlow(issuePattern()),
      }),
      selectionCount: hashes.length,
      compare: mode.kind === 'compare' ? { left: mode.left, right: mode.right } : null,
      byParent: await this.byParent(repository, mode.kind === 'single' ? primary : null),
      filteredPaths: [...this.filters.paths],
    };
  }

  /** Patterns already reported as too slow this session, so each is said once. */
  private readonly slowPatterns = new Set<string>();

  private issuePatternTooSlow(pattern: string): void {
    if (this.slowPatterns.has(pattern)) return;
    this.slowPatterns.add(pattern);
    this.repositories.warn(`log.issuePattern "${redactUrls(pattern).slice(0, 200)}" took longer than ${ISSUE_TIME_LIMIT_MS} ms on a commit message and was stopped; no issue links are shown for such messages. A pattern with nested quantifiers, such as (a+)+, backtracks without end.`);
  }

  /** REQ-LOG-062: a single merge commit's files against each parent, one `git diff` each. */
  private async byParent(repository: Repository, hash: string | null): Promise<CommitDetails['byParent']> {
    if (hash === null) return [];
    const parents = this.commits.parentsOf(hash);
    if (parents.length < 2) return [];
    return Promise.all(parents.map(async (parent, index) => ({
      parent: index + 1,
      abbreviated: parent.slice(0, 7),
      files: parseNameStatus(await this.git.text(parentDiffArgs(hash, index + 1), { cwd: repository.root })),
    })));
  }

  // --- Filters, navigation and highlighters (WP-3.4) ----------------------------------

  private filters: LogFilters = NO_FILTERS;
  private highlighters: HighlighterId[] = [];
  /**
   * REQ-TW-021: which repository each loaded commit came from.
   *
   * Carried per commit rather than looked up, because a hash is only unique *within* a
   * repository and every row action — the diff, the menu, the details pane — has to run
   * against the one that produced it.
   */
  /** The loaded commits: hashes, parents as indices, roots as indices; see `LogModel`. */
  private readonly commits = new LogModel();
  private myEmail = '';
  private currentBranchCommits: ReadonlySet<string> = new Set();
  private alreadyCherryPicked: ReadonlySet<string> = new Set();
  private selected: string | null = null;

  /**
   * REQ-LOG-036: filters persist per workspace, and say so on restore.
   *
   * `workspaceState` rather than a setting: a filter is a transient view state, not a
   * preference somebody would want in their dotfiles, and it is per workspace by nature.
   */
  private static readonly FILTERS_KEY = 'gongjubao.log.filters';

  private restoreFilters(): void {
    const stored = this.context.workspaceState.get<LogFilters>(GraphView.FILTERS_KEY);
    if (stored) this.filters = { ...NO_FILTERS, ...stored };
    const notice = restoredNotice(this.filters);
    // The requirement's reason: a filter restored silently makes an empty log look like
    // an empty repository, and the user goes looking for a bug in their clone.
    if (notice) void safeWindow.showInformationMessage(localise(notice), RESET_FILTERS_ACTION)
      .then((choice) => { if (choice === RESET_FILTERS_ACTION) void this.resetFilters(); });
  }

  private async setFilters(filters: LogFilters): Promise<void> {
    const before = this.filters;
    const kept = this.selected;
    const root = kept === null ? undefined : this.commits.rootOf(kept);
    this.filters = filters;
    // The rows of the filter before are of no use, and its git can run for as long as the deadline.
    this.pageAbort.abort();
    this.closeStream();
    // A filter changes what is *shown*, never what the repositories are, so this reloads.
    // REQ-PERF-006's budget is stated against this path.
    // Asked for in the same turn as the change: during a wait for the storage a reload that was queued before could start,
    // read the new filter, and leave this one to walk the history with it a second time.
    await Promise.all([this.context.workspaceState.update(GraphView.FILTERS_KEY, filters), this.reload()]);
    // REQ-LOG-138: the selected commit stays selected and in view. A filter removed lists it again, so
    // the Log pages to it; a filter added or changed keeps it only when the first page has it, and pages nothing.
    if (kept === null || root === undefined || this.selected !== kept) return;
    if (this.commits.has(kept)) this.send({ kind: 'selection', hash: kept, keep: true });
    else if (onlyClears(before, filters)) await this.select(root, kept, true);
  }

  /** REQ-LOG-032: the action the empty state offers. */
  async resetFilters(): Promise<void> {
    await this.setFilters(NO_FILTERS);
  }

  /**
   * REQ-LOG-080: a hash prefix, branch or tag, and an honest answer when it is filtered out.
   * `given` is a hash a commit message links to (REQ-LOG-052), which skips the prompt.
   */
  async goToRef(given?: string): Promise<void> {
    const repository = this.scoped()[0];
    if (!repository) return;
    const entry = given ?? await safeWindow.showInputBox({ prompt: GO_TO_PROMPT });
    if (!entry) return;

    const resolve = async (args: string[]) =>
      (await this.git.run(args, { cwd: repository.root })).exitCode === 0;

    let hash: string | null = null;
    const out = await resolveRef(this.repositories.git, repository.root, entry.trim());
    if (out !== '') hash = out;

    // Whether it exists *at all*, independent of the filters, is what separates "you
    // filtered it out" from "there is no such thing" — REQ-LOG-080 forbids conflating them.
    const reachable = hash !== null && hasAnyFilter(this.filters) &&
      await resolve(['merge-base', '--is-ancestor', '--end-of-options', hash, 'HEAD']);

    const result = resolveGoTo(entry, hash, this.commits, reachable);
    switch (result.kind) {
      case 'found':
        this.selected = result.hash;
        this.send({ kind: 'selection', hash: result.hash });
        return;
      case 'notLoaded':
        await this.select(repository.root, result.hash);
        return;
      case 'filtered': {
        const choice = await safeWindow.showWarningMessage(localise(result.message), result.action);
        if (choice === result.action) await this.resetFilters();
        return;
      }
      case 'unknown':
        void safeWindow.showWarningMessage(localise(result.message));
        return;
    }
  }

  /** REQ-LOG-081: parent and child, offering the choice where there is one. */
  async goTo(direction: 'parent' | 'child'): Promise<void> {
    // The page being loaded is the one to navigate: a commit made a moment ago is in it and not
    // in the rows from before. Reading the incoming commits made reloads long enough for
    // IT-LOG-081 to step from a list that had not caught up.
    await this.work;
    if (!this.selected) return;
    const move = navigate(this.commits, this.selected, direction);
    if (move.kind === 'none') return;
    if (move.kind === 'move') {
      this.selected = move.hash;
      this.send({ kind: 'selection', hash: move.hash });
      return;
    }
    // Several children: the requirement forbids an arbitrary pick.
    const picked = await vscode.window.showQuickPick(
      move.hashes.map((hash) => ({ label: hash.slice(0, 8), hash })),
      {
        title: vscode.l10n.t('Go to {0}', direction),
        placeHolder: localise(message('{0} {0,choice,1#child|2#children}', move.hashes.length)),
      },
    );
    if (picked) {
      this.selected = picked.hash;
      this.send({ kind: 'selection', hash: picked.hash });
    }
  }

  /** REQ-LOG-033, REQ-LOG-034: the multi-select picker with its exclusion state. */
  async filterByBranch(given?: readonly string[]): Promise<void> {
    // **The refs when a caller has them, the picker when it does not.** Same reason as
    // `gongjubao.addRepository`: a command whose only input is a modal cannot be exercised,
    // and REQ-TST-054 is the rule that such a command is the one most likely to be broken.
    if (given) {
      await this.setFilters({ ...this.filters, branches: [...given] });
      return;
    }
    // The first in scope. A ref picker spanning several repositories would have to say which
    // repository each `main` belongs to, and REQ-LOG-033 describes one list of refs — so this
    // narrows rather than guesses, and the requirement can grow it when it is asked for.
    const repository = this.scoped()[0];
    if (!repository) return;
    // REQ-LOG-118: **newest activity first**, the order
    // anyone scanning for the branch they were just on wants. `--sort` is git's, so the
    // ordering costs nothing here and is the same one `git branch --sort` gives.
    const listed = await this.git.text(
      ['for-each-ref', '--sort=-committerdate', '--format=%(refname)'], { cwd: repository.root },
    );
    const favourites = new Set(favouriteBranches(this.context.workspaceState, repository.root));
    const recent = new Set(await recentBranches(this.repositories.git, repository.root));
    // REQ-LOG-033: the sections, a ref in each it qualifies for (a starred local branch is in
    // Favourites and in Local Branches). `refs/remotes/<remote>/HEAD` points at a branch
    // already listed.
    const refs: Array<PickerRef & { ref: string }> = [{ name: 'HEAD', kind: 'head', ref: 'HEAD' }];
    for (const ref of listed.split('\n').map((line) => line.trim()).filter(Boolean)) {
      if (ref.startsWith('refs/remotes/') && ref.endsWith('/HEAD')) continue;
      const name = ref.replace(/^refs\/(heads|remotes|tags)\//, '');
      const kind = ref.startsWith('refs/tags/') ? 'tag' : ref.startsWith('refs/remotes/') ? 'remoteBranch' : 'localBranch';
      if (!ref.startsWith('refs/heads/') && kind === 'localBranch') continue;
      refs.push({ name, kind, ref, favourite: favourites.has(name), recent: recent.has(name) });
    }

    // REQ-LOG-034: a ref is included (ticked), excluded (its button), or neither — explicit
    // states rather than a typed `-branch` sigil, which the specification records as
    // unverified and which a branch genuinely named `-thing` would make ambiguous. The state is
    // a word on the row as well as an icon, so it is not carried by the icon alone.
    type Item = vscode.QuickPickItem & { ref?: string };
    const excluded = new Set(this.filters.excluded);
    const exclude: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('circle-slash'), tooltip: vscode.l10n.t('Exclude from the Log') };
    const restore: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('discard'), tooltip: vscode.l10n.t('Stop excluding') };
    const build = (): Item[] => [...groupForPicker(refs)].flatMap(([section, members]) => [
      { label: SECTION_LABELS[section], kind: vscode.QuickPickItemKind.Separator },
      ...members.map((member) => {
        const ref = (member as PickerRef & { ref: string }).ref;
        return {
          label: member.name,
          ref,
          ...(excluded.has(ref) ? { description: vscode.l10n.t('excluded') } : {}),
          buttons: [excluded.has(ref) ? restore : exclude],
        };
      }),
    ]);

    const picker = vscode.window.createQuickPick<Item>();
    picker.canSelectMany = true;
    picker.title = vscode.l10n.t('Branches to show');
    picker.placeholder = vscode.l10n.t('Select refs; their history is unioned. The button excludes one.');
    picker.matchOnDescription = true;
    const select = (included: ReadonlySet<string>) => {
      picker.selectedItems = picker.items.filter((item) => item.ref !== undefined && included.has(item.ref) && !excluded.has(item.ref));
    };
    picker.items = build();
    select(new Set(this.filters.branches));

    const chosen = await new Promise<{ branches: string[]; excluded: string[] } | undefined>((resolve) => {
      picker.onDidTriggerItemButton(({ item }) => {
        if (!item.ref) return;
        const included = new Set(picker.selectedItems.flatMap((each) => (each.ref ? [each.ref] : [])));
        if (excluded.has(item.ref)) excluded.delete(item.ref);
        else excluded.add(item.ref);
        picker.items = build();
        select(included);
      });
      picker.onDidAccept(() => {
        const branches = [...new Set(picker.selectedItems.flatMap((each) => (each.ref && !excluded.has(each.ref) ? [each.ref] : [])))];
        resolve({ branches, excluded: [...excluded] });
        picker.hide();
      });
      picker.onDidHide(() => {
        resolve(undefined);
        picker.dispose();
      });
      picker.show();
    });
    if (!chosen) return;
    await this.setFilters({ ...this.filters, branches: chosen.branches, excluded: chosen.excluded });
  }

  /**
   * REQ-LOG-118: filter by one or more authors.
   *
   * The dimension has been in `LogFilters` since WP-3.4 and `filterArgs` has emitted
   * `--author=` for each of them all along; what there was no way to do is *choose* any.
   */
  async filterByUser(given?: readonly string[]): Promise<void> {
    if (given) {
      await this.setFilters({ ...this.filters, users: [...given] });
      return;
    }
    const repository = this.scoped()[0];
    if (!repository) return;

    const sampled = await this.git.text(
      authorSampleArgs(AUTHOR_SAMPLE), { cwd: repository.root },
    );
    const authors = authorsFrom(sampled);
    if (authors.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('This repository has no commits to take authors from.'));
      return;
    }

    const picked = await vscode.window.showQuickPick(
      authors.map((author) => ({
        label: author.name,
        description: author.email,
        picked: this.filters.users.includes(author.email),
        email: author.email,
      })),
      {
        canPickMany: true,
        title: vscode.l10n.t('Authors to show'),
        // Says it is a sample rather than implying the list is every author who ever
        // committed — see `authorsFrom` for why it is bounded.
        placeHolder: vscode.l10n.t('Select authors from the last {0} commits; several may be selected', AUTHOR_SAMPLE),
      },
    );
    if (!picked) return;
    await this.setFilters({ ...this.filters, users: picked.map((item) => item.email) });
  }

  /**
   * REQ-LOG-118: show verified commits, unverified ones, or both.
   *
   * **The only dimension git cannot answer**, so unlike every other filter this one is applied
   * to the commits a page returned — see `load` for the two seams that keeps intact. What
   * "verified" means here is git's own answer, which is the one available offline, on a private
   * repository and with no account: a good signature made with a key this machine trusts.
   */
  async filterBySignature(given?: readonly SignatureFilter[]): Promise<void> {
    if (given) {
      await this.setFilters({ ...this.filters, signatures: [...given] });
      return;
    }
    const picked = await vscode.window.showQuickPick(
      [
        { label: vscode.l10n.t('Verified'), description: vscode.l10n.t('a good signature from a key this machine trusts'), value: 'verified' as const },
        { label: vscode.l10n.t('Not verified'), description: vscode.l10n.t('unsigned, or a signature that did not check out'), value: 'unverified' as const },
      ].map((item) => ({ ...item, picked: this.filters.signatures.includes(item.value) })),
      {
        canPickMany: true,
        title: vscode.l10n.t('Signature'),
        placeHolder: vscode.l10n.t('Select none to show both'),
      },
    );
    if (!picked) return;
    await this.setFilters({ ...this.filters, signatures: picked.map((item) => item.value) });
  }

  /**
   * REQ-LOG-118: filter to a span of time.
   *
   * **Two input boxes, because VS Code has no date picker.** The API has none; what it does have is `showInputBox`, and what git has is a date parser
   * that takes `2 weeks ago` as readily as `2026-01-31`. Imposing a format here would be this
   * file inventing a grammar and then disagreeing with the one that actually runs.
   */
  async filterByDate(given?: { since?: string; until?: string }): Promise<void> {
    if (given) {
      await this.setFilters({
        ...this.filters,
        since: dateBound(given.since),
        until: dateBound(given.until),
      });
      return;
    }
    const ask = async (title: string, value: string | null): Promise<string | undefined> =>
      safeWindow.showInputBox({
        title,
        value: value ?? '',
        prompt: vscode.l10n.t('A date, or anything git accepts — 2026-01-31, 2 weeks ago, yesterday. Empty for no bound.'),
      });

    const since = await ask(vscode.l10n.t('Show commits since'), this.filters.since);
    // Cancelled, as distinct from cleared: `undefined` leaves the filters alone, `''` removes
    // the bound. Treating them alike would make Escape a way to lose a filter.
    if (since === undefined) return;
    const until = await ask(vscode.l10n.t('Show commits until'), this.filters.until);
    if (until === undefined) return;

    await this.setFilters({ ...this.filters, since: dateBound(since), until: dateBound(until) });
  }

  /**
   * REQ-LOG-030: the path dimension — files or folders, chosen in VS Code's own open dialog
   * from the repository in scope, and given to git as `-- <paths>`.
   *
   * `filters.paths` was in `LogFilters`, chipped and passed to git since WP-3.4 with nothing
   * able to fill it. A path outside the repository is dropped, not passed.
   */
  async filterByPath(given?: readonly string[]): Promise<void> {
    const repository = this.scoped()[0];
    if (!repository) return;
    let chosen: readonly string[];
    if (given) {
      chosen = given;
    } else {
      const picked = await vscode.window.showOpenDialog({
        title: vscode.l10n.t('Show commits that touch'),
        openLabel: vscode.l10n.t('Filter'),
        defaultUri: vscode.Uri.file(repository.root),
        canSelectFiles: true,
        canSelectFolders: true,
        canSelectMany: true,
      });
      if (!picked) return;
      chosen = picked.map((uri) => relative(repository.root, uri.fsPath).split(sep).join('/'));
    }
    const paths = chosen.map((path) => (path === '' ? '.' : path))
      .filter((path) => path === '.' || containedPath(path) !== null);
    await this.setFilters({ ...this.filters, paths: paths.includes('.') ? [] : paths });
  }

  /** REQ-LOG-008: the title bar's Collapse Linear Branches toggle; the setting persists it. */
  /** REQ-LOG-134: Log: Toggle Compact Graph. A drawing change only, so no reload. */
  async toggleCompactGraph(): Promise<boolean> {
    const next = !(read<boolean>('log.compactGraph') ?? true);
    await this.writing('compactGraph', () => vscode.workspace.getConfiguration('gongjubao.log')
      .update('compactGraph', next, vscode.ConfigurationTarget.Global));
    this.send({ kind: 'settings', settings: this.settings() });
    return next;
  }

  async toggleCollapseLinearBranches(): Promise<boolean> {
    const next = !(read<boolean>('log.collapseLinearBranches') ?? false);
    await this.writing('collapseLinearBranches', () => vscode.workspace.getConfiguration('gongjubao.log')
      .update('collapseLinearBranches', next, vscode.ConfigurationTarget.Global));
    this.send({ kind: 'settings', settings: this.settings() });
    await this.reload();
    return next;
  }

  /** REQ-LOG-040. */
  async toggleHighlighter(): Promise<void> {
    const picked = await vscode.window.showQuickPick(
      HIGHLIGHTERS.map((highlighter) => ({
        label: highlighter.title,
        picked: this.highlighters.includes(highlighter.id),
        id: highlighter.id,
      })),
      { canPickMany: true, title: vscode.l10n.t('Highlighters') },
    );
    if (!picked) return;
    const before = this.highlighters;
    this.highlighters = picked.map((item) => item.id);
    // REQ-LOG-040: "relative to a chosen source branch". Asked when the highlighter is
    // turned on, or is on with nothing chosen for this repository; turning it off and on again
    // is how the source changes, which the pick's title says.
    const root = this.scoped()[0]?.root;
    if (root !== undefined && this.highlighters.includes('notCherryPicked')
      && (!before.includes('notCherryPicked') || this.cherrySource(root) === undefined)) {
      await this.chooseCherrySource(root);
    }
    await this.reload();
  }

  /** The branch "Not Cherry-Picked Commits" measures against, per repository. */
  private cherrySource(root: string): string | undefined {
    return this.context.workspaceState.get<string>(`${CHERRY_SOURCE_KEY}:${root}`);
  }

  private async chooseCherrySource(root: string): Promise<void> {
    const listed = await this.git.records(branchListArgs(), { cwd: root });
    const branches = parseBranchRefs(listed.records)
      .filter((ref) => !ref.current && !ref.ref.startsWith('refs/tags/'))
      .map((ref) => ref.name);
    const stored = this.cherrySource(root);
    const choice = await vscode.window.showQuickPick(
      branches.map((name) => ({ label: name, picked: name === stored })),
      { title: vscode.l10n.t('Source branch for Not Cherry-Picked Commits (toggle it off and on to change)') },
    );
    // Cancelled: the highlighter stays on and greys nothing until a source is chosen.
    if (choice) await this.context.workspaceState.update(`${CHERRY_SOURCE_KEY}:${root}`, choice.label);
  }

  /**
   * Select a commit from outside the log (REQ-HIS-004's "Show in VCS Log", blame's Show Commit
   * Details).
   *
   * It answered "doesn't match the filters" for every commit not in the pages
   * loaded so far — which, since the Log pages its history and blame names old commits, was
   * most of them, and all of them when the Log had not been opened yet. REQ-LOG-080's answer
   * is for a commit the filters exclude; one that is merely further down is paged to.
   */
  async reveal(hash: string): Promise<void> {
    if (!isCommitHash(hash)) return;
    let found: { root: string; hash: string } | undefined;
    for (const repository of this.scoped()) {
      const full = await resolveRef(this.repositories.git, repository.root, `${hash}^{commit}`);
      if (full !== '') {
        found = { root: repository.root, hash: full };
        break;
      }
    }
    if (!found) {
      void safeWindow.showWarningMessage(localise(notAHash(hash.slice(0, 8))));
      return;
    }
    if (!this.pageLive) {
      this.pendingReveal = found;
      return;
    }
    await this.select(found.root, found.hash);
  }

  /**
   * Select `hash`, paging the Log forward to it when it is further down. Whether the Log lists it
   * at all is git's answer, not the loaded pages': `rev-list` with the Log's own filters and
   * walk options, from its refs, minus the commit's parents' ancestry, lists the commit itself
   * exactly when the Log would. Only then is it paged to.
   *
   * ponytail: the paging reads every page before the commit, which on a 250 000-commit history
   * and a commit near the root is the whole history. Upgrade path: a position query
   * (`rev-list --count`) and a skip straight to its page.
   */
  private async select(root: string, hash: string, keep = false): Promise<void> {
    await this.work;
    // Queued with the page's own `requestMore`s, not kept out by them: each page reads the cursor
    // when its turn comes, so the two interleave without asking for the same page twice.
    // Git lists it and the pages ran out first: the rows are older than the history (a commit
    // made since the last reload is not in them), so the Log is reloaded once and paged again.
    if (!this.commits.has(hash) && await this.listsCommit(root, hash)) {
      for (let attempt = 0; attempt < 2 && !this.commits.has(hash); attempt++) {
        if (attempt === 1) await this.reload();
        while (!this.commits.has(hash)) {
          const before = this.loaded;
          await this.inOrder(() => this.load(this.loaded));
          if (this.loaded === before) break;
        }
      }
    }
    if (this.commits.has(hash)) {
      this.selected = hash;
      this.send(keep ? { kind: 'selection', hash, keep } : { kind: 'selection', hash });
      return;
    }
    // `keep`: the selection kept over a filter removed (REQ-LOG-138); a commit git no longer lists is left, unsaid.
    if (keep) return;
    if (!hasAnyFilter(this.filters)) {
      void safeWindow.showWarningMessage(
        vscode.l10n.t('{0} is not on the branches the Log shows.', hash.slice(0, 8)));
      return;
    }
    const choice = await safeWindow.showWarningMessage(
      localise(doesNotMatchFilters(hash.slice(0, 8))), VIEW_AND_RESET,
    );
    if (choice === VIEW_AND_RESET) {
      await this.resetFilters();
      await this.select(root, hash);
    }
  }

  /** Whether the Log, as filtered now, lists `hash` (see `select`). */
  private async listsCommit(root: string, hash: string): Promise<boolean> {
    const settings = this.settings();
    const syntax = await this.grepSyntax(root);
    if (syntax === null) return false;
    const filters = filterArgs(this.filters, read<boolean>('log.showAgentCheckpoints'), syntax);
    const end = filters.indexOf('--');
    const listed = await this.git.text([
      'rev-list',
      ...(settings.firstParentOnly ? ['--first-parent'] : []),
      ...(settings.noMerges ? ['--no-merges'] : []),
      ...(end < 0 ? filters : filters.slice(0, end)),
      `^${hash}^@`,
      ...(end < 0 ? [] : filters.slice(end)),
    ], { cwd: root });
    return listed.split('\n').includes(hash);
  }

  /** The commit the log has selected, for a command invoked without an argument. */
  /**
   * REQ-DIF-020: the Log's whitespace policy, as git flags. It was stored by Ignore Changes
   * and read by nothing.
   */
  private ignoreArgs(): string[] {
    return ignorePolicyArgs(policyFor(this.context.workspaceState.get(surfaceStateKey('log')), read('diff.ignorePolicy')));
  }

  get selectedHash(): string | null {
    return this.selected;
  }

  /** REQ-LOG-082: Ctrl+L focuses the text filter, which lives in the webview. */
  focusTextFilter(): void {
    this.send({ kind: 'focusFilter' });
  }

  /**
   * REQ-LOG-035: a second log, with its own filters.
   *
   * A `WebviewPanel` in an editor tab rather than a second view in the sidebar, matching
   * `Vcs.Log.OpenAnotherTabInEditor`. It gets its **own** `GraphView`, which is the whole
   * point of the requirement: opening a new tab must not reset the existing tab's filters,
   * and sharing this instance's state would do exactly that.
   */
  async openAnotherTab(): Promise<void> {
    const panel = vscode.window.createWebviewPanel(
      'gongjubao.graphTab', 'Git Log', vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')] },
    );
    // The same history hook: a commit's changed files behave identically in a
    // detached tab, which is what REQ-LOG-110's "an independent view" means.
    const own = new GraphView(this.context, this.repositories, this.diffs, this.showHistory);
    own.adopt(panel);
  }

  /**
   * Drive this view from a panel rather than a sidebar view.
   *
   * `WebviewView` and `WebviewPanel` share the `webview` member and nothing else useful,
   * so the parts that differ are the two lines here rather than a parallel class.
   */
  adopt(panel: vscode.WebviewPanel): void {
    this.panel = panel;
    this.pageLive = false;
    this.restoreFilters();
    panel.webview.html = this.html(panel.webview);
    panel.webview.onDidReceiveMessage((raw: unknown) => {
      if (this.questions.takes(raw)) return;
      const message = parseMessage(raw, FROM_WEBVIEW_KINDS);
      if (message) void this.receive(message as FromWebview);
    });
    const owner = addLogMenuOwner(this);
    const tips = this.repositories.onDidChange(() => this.sendTips());
    panel.onDidDispose(() => {
      owner.dispose();
      tips.dispose();
      this.panel = undefined;
      this.questions.gone();
    });
    // Its page is not kept while it is hidden.
    panel.onDidChangeViewState(() => { if (!panel.visible) this.questions.gone(); });
  }

  /**
   * The repository-wide answers the highlighters need (REQ-LOG-040).
   *
   * Computed once per refresh, not per row: `git cherry` walks two histories and
   * `rev-list` walks one, and doing either per row would make the graph unusable on any
   * real repository.
   */
  private async refreshHighlightInputs(root: string, branch: string | undefined): Promise<void> {
    if (this.highlighters.length === 0) {
      this.currentBranchCommits = new Set();
      this.alreadyCherryPicked = new Set();
      return;
    }
    this.myEmail = (await this.repositories.git.configValue(root, 'user.email')) ?? '';

    if (this.highlighters.includes('currentBranch') && branch) {
      const listed = await this.git.text(
        ['rev-list', '--end-of-options', branch], { cwd: root },
      );
      this.currentBranchCommits = new Set(listed.split('\n').map((line) => line.trim()).filter(Boolean));
    } else {
      this.currentBranchCommits = new Set();
    }

    const source = this.cherrySource(root);
    if (this.highlighters.includes('notCherryPicked') && source !== undefined && branch) {
      const listed = await this.git.text(
        cherryArgs(source, branch), { cwd: root },
      );
      this.alreadyCherryPicked = new Set(parseCherry(listed).alreadyThere);
    } else {
      this.alreadyCherryPicked = new Set();
    }
  }

  /**
   * REQ-LOG-115: git's signature state for the rows on screen, asked lazily.
   *
   * The page no longer asks for `%G?` (the verifier runs once per signed commit, 1 247 ms for
   * 200), so the webview names its visible rows and this answers them. One git process per
   * repository at a time; hashes that arrive meanwhile wait for the next. Answers are kept until
   * the next reload, which is also how a changed keyring or allowed-signers file is picked up.
   */
  private signatureLookup: SignatureLookup | undefined;
  private get signatures(): SignatureLookup {
    return this.signatureLookup ??= new SignatureLookup(this.repositories.git, (entries) => this.send({ kind: 'signatures', entries }));
  }
  /** Which loaded commit lives in which repository, for the lookup's `cwd`. */
  private rootOf = new Map<string, string>();

  /** Public for tier 2: resolves when every lookup this asked for has answered. */
  async lookUpSignatures(given: readonly unknown[]): Promise<void> {
    // Webview input: `request` keeps hashes only, and bounded, so the argv stays one page's worth.
    const known = await this.signatures.request(given, (hash) => this.rootOf.get(hash));
    if (known.length > 0) this.send({ kind: 'signatures', entries: known });
    await this.signatures.settled();
  }

  /** REQ-LOG-104: re-read refs and reload the visible page. */
  /**
   * REQ-LOG-104: re-read refs **and** reload the visible page.
   *
   * The rescan is what makes this different from `reload`, and it is why only the explicit
   * Refresh calls it: measured on the 250 000-commit reference repository, a cold
   * `rescan()` is **2 553 ms** — two thirds of REQ-PERF-001's whole first paint, and more
   * than twice its budget on its own. Nothing else here needs it. The `onDidChange`
   * subscriber is *woken by* a rescan that has just finished; a filter or scope change
   * cannot alter repository state; and the first paint runs after `initialise()` has already
   * discovered everything.
   */
  async refresh(): Promise<void> {
    await this.repositories.rescan();
    await this.reload();
  }

  /** Reload the visible page against the repositories as they are already known. */
  /**
   * A scope change reloads only when it changes which repositories the Log shows.
   *
   * One repository open, every row of the Worktrees view scopes to the one already drawn, and the
   * reload it set off re-read 1 000 rows of the same history on `large`: 1.4–2.2 s of a dimmed page.
   */
  async scopeChanged(): Promise<void> {
    if (this.scoped().map((repository) => repository.root).join('\0') === this.drawnRoots) return;
    return this.reload();
  }

  /** The repositories the last reload drew, as `scopeChanged` compares them. */
  private drawnRoots: string | undefined;

  /**
   * `quiet`: a reload nobody asked for here (refs moved by a fetch, the repository's state changed) redraws the rows
   * in place, without `busy` and so without the webview's dim and overlay. A reload that is not quiet, joining a queued quiet one, makes it show `busy` after all.
   */
  async reload(options: { quiet?: boolean } = {}): Promise<void> {
    this.showShallow();
    // A reload already waiting will read the same state this one would; running both means
    // two first pages for one change. See `work` for why they may not simply overlap.
    if (this.reloadQueued) {
      if (options.quiet !== true) this.queuedQuiet = false;
      return this.work;
    }
    this.reloadQueued = true;
    this.queuedQuiet = options.quiet === true;
    return this.inOrder(async () => {
      this.reloadQueued = false;
      // From here a change of the filter queues a reload of its own, and ends this one at any of its waits.
      this.pageAbort = new AbortController();
      const quiet = this.queuedQuiet;
      // A quiet reload reloads as many rows as were shown, so a place past the first page
      // is still there to keep.
      const atLeast = quiet ? this.shown : 0;
      this.drawnRoots = this.scoped().map((repository) => repository.root).join('\0');
      this.loaded = 0;
      this.shown = 0;
      await this.refreshAvailableActions();
      this.send({ kind: 'settings', settings: this.settings() });
      await this.load(0, quiet, atLeast);
      // After the page, not before: what was drawn is what a later change is compared with,
      // and a state read before the page would make the next change look like this one.
      this.drawnAgainst = historySignals(this.scoped());
    });
  }

  /**
   * REQ-PERF-011: offer the commit-graph, or write it, or say nothing.
   *
   * Every branch of the decision is `commitGraphDecision`'s; this is the part that touches
   * the workspace. Public for tier 2, which cannot make a page take five seconds on demand
   * but can ask what this does with one that did.
   */
  /**
   * REQ-LOG-119: ask the host about a page's commits, and send only what changed.
   *
   * A page whose answers are cached, or whose repository nobody may ask about, sends no
   * message at all — the webview keeps what it was already showing, which for the default
   * setting is git's answer alone.
   */
  private async annotateFromHost(repository: Repository, hashes: readonly string[]): Promise<void> {
    const found = await this.hostVerification.verify(repository, hashes);
    if (found.size === 0) return;
    this.send({ kind: 'hostSignatures', entries: [...found] });
  }

  async considerCommitGraph(repository: Repository, pageMs: number): Promise<void> {
    const setting = read<CommitGraphSetting>('log.commitGraph') ?? 'ask';
    const decision = commitGraphDecision({
      setting,
      pageMs,
      trusted: this.repositories.git.trusts(repository.root),
      hasCommitGraph: await this.hasCommitGraph(repository),
      alreadyAsked: this.askedAbout.has(repository.root),
    });
    if (decision === 'nothing') return;
    if (decision === 'write') {
      await this.writeCommitGraph(repository);
      return;
    }

    // Answered either way, this repository is not asked again in this session — which is the
    // whole of "and MUST NOT offer again once the offer has been answered".
    this.askedAbout.add(repository.root);
    const write = vscode.l10n.t('Write One');
    const never = vscode.l10n.t('Never for This Repository');
    const choice = await safeWindow.showInformationMessage(
      vscode.l10n.t(
        'The log took {0}s in {1}. Git can cache the commit graph inside the repository, which '
        + 'makes this much faster.',
        (pageMs / 1000).toFixed(1), repository.identity.label),
      write, never,
    );
    if (choice === write) await this.writeCommitGraph(repository);
    // `Never` is remembered by the setting rather than in memory: a refusal the user has to
    // repeat next session is a refusal that was not heard.
    if (choice === never) {
      if (refuseWhenUntrusted('Changing a workspace setting')) return;
      await vscode.workspace.getConfiguration('gongjubao').update(
        'log.commitGraph', 'off', vscode.ConfigurationTarget.Workspace);
    }
  }

  /** REQ-PERF-011: the write itself, reported rather than silent. */
  private async writeCommitGraph(repository: Repository): Promise<void> {
    // Reported, because `--changed-paths` makes this a genuinely long write: 8 389 ms on the
    // 250 000-commit reference repository, against 1 633 ms without the Bloom filters. A
    // button that appears to do nothing for eight seconds is a button that gets pressed twice.
    const result = await safeWindow.withProgress(
      { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Writing the commit graph…') },
      () => this.git.run(writeCommitGraphArgs(), {
        cwd: repository.root, intent: 'mutate', review: EXEMPT.commitGraph,
      }));
    if (result.exitCode !== 0) {
      void safeWindow.showWarningMessage(
        vscode.l10n.t('Could not write the commit graph: {0}.', gitReason(result)));
      return;
    }
    /**
     * **Not reloaded.** A commit-graph changes how fast git **walks**, not what it returns: the rows a
     * reload would produce are the same rows, so the reload buys nothing anyone can see and
     * costs the user every row they had scrolled past. `reload` pages from `skip=0`.
     *
     * Measured, by a probe that caught it in the act: during a full scroll of the 250 000-commit
     * repository, a page slow enough to trigger the offer wrote the graph and reloaded
     * underneath the scroll — `loaded` went from **26 000 back to 0** with no user action. It
     * is REQ-LOG-100's defect arriving from inside the log rather than from a rescan.
     *
     * The benefit needs no reload: the *next* page git walks uses the graph.
     */
  }

  private async hasCommitGraph(repository: Repository): Promise<boolean> {
    for (const path of COMMIT_GRAPH_PATHS) {
      try {
        await vscode.workspace.fs.stat(vscode.Uri.file(`${repository.commonDir}/${path}`));
        return true;
      } catch {
        // Not this one.
      }
    }
    return false;
  }

  /** One page of history, laid out and sent. */
  private fetchTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * REQ-LOG-122: refs moved — a fetch, an Update of another branch, a branch made or
   * deleted. `historySignals` follows the checked-out branch, so none of those reloaded the
   * Log, and a fetch that brought commits for another branch left it as it was. One reload for
   * a burst, as a fetch writes many refs.
   */
  private refsMoved(): void {
    // A parked stream's decorations are the refs at its start; hidden, nothing reloads it.
    if (!this.view?.visible) {
      this.closeStream();
      return;
    }
    clearTimeout(this.fetchTimer);
    this.fetchTimer = setTimeout(() => void this.refsSettled(), 150);
  }

  /** `refsMoved`'s burst is over: reload, quietly, when the refs differ from the ones the rows were drawn against. */
  private async refsSettled(): Promise<void> {
    // Hidden since the event: nothing to redraw, and no git to run (relfix4: this listing ran
    // after the Log was hidden, inside IT-PERF-013's count of a rescan's processes).
    if (!this.view?.visible) return;
    // A commit moves a ref and the checked-out branch both, and the state event has already
    // reloaded for it: only refs this drawing did not see are worth a second walk. Compared after the reloads already
    // started or waiting: one that reads the tips after this event drew them, and a comparison with the tips before
    // it walked the history a second time, its rows gone while it did (IT-LOG-136, the gate's sha256Reftable flake).
    const read = () => this.refTips(this.scoped());
    const tips = await this.work.then(read, read);
    if (tips !== this.drawnTips) void this.reload({ quiet: true });
  }

  /** The extension's log, assigned from `activate`. */
  output: Pick<vscode.LogOutputChannel, 'warn'> | undefined;

  /** The Log's one parked `git log`, for the single root it is showing. */
  private stream: LogStream | undefined;
  /** How long a stream nobody reads from lives; a test shortens it. */
  streamIdleMs = 60_000;
  /** Whether pages may come from a stream at all; a test of the `--skip` route turns it off. */
  streaming = true;

  /** The multi-root Log's streams, one per repository up to `MAX_STREAMED_ROOTS`. */
  private multiStream: MultiStream | undefined;

  private closeStream(): void {
    this.stream?.dispose();
    this.stream = undefined;
    this.multiStream?.dispose();
    this.multiStream = undefined;
  }

  /**
   * A page of records for one root. The first page starts a stream; a later one is taken
   * from it when it is the same walk at the same position, and otherwise — after an idle
   * timeout, a crash, a change that bypassed reload — comes from `--skip`, which REQ-LOG-009's
   * one order makes identical. A stream that died mid-page is topped up the same way, so a
   * short page still only ever means the end of history.
   */
  private async streamedPage(root: string, query: GraphQuery, skip: number, limit: number, signal: AbortSignal): Promise<GraphRecord[]> {
    const args = streamGraphArgs(query);
    const key = [root, ...args].join('\0');
    if (skip === 0) {
      this.closeStream();
      this.stream = new LogStream(this.repositories.git, root, args, key, this.streamIdleMs);
    }
    const stream = this.stream;
    if (!stream?.serves(key, skip)) {
      this.closeStream();
      return this.pagedRecords(root, { ...query, skip, limit }, signal);
    }
    const { records, complete } = await stream.take(limit);
    if (complete) return records;
    this.closeStream();
    return [...records, ...await this.pagedRecords(root, { ...query, skip: skip + records.length, limit: limit - records.length }, signal)];
  }

  /** Whether the text filter is a regular expression. */
  private readonly regexFilter = (): boolean => this.filters.regex && this.filters.text.trim() !== '';

  /** The pattern git was last asked about, and how it reads it. */
  private askedSyntax: { readonly text: string; readonly syntax: GrepSyntax | null } | undefined;

  /** How git reads the regex filter as the index does; null when it cannot. */
  private async grepSyntax(cwd: string): Promise<GrepSyntax | null> {
    const { text } = this.filters;
    if (!this.regexFilter()) return 'extended';
    if (this.askedSyntax?.text === text) return this.askedSyntax.syntax;
    // A probe that failed for another reason says nothing of the pattern: the page asks git with it, and the next page asks again.
    let unknown: GrepSyntax | null = null;
    let syntax: GrepSyntax | null = null;
    for (const each of ['perl', 'extended'] as const) {
      if (gitPattern(text, each) === null) continue;
      const { exitCode, cancelled, stderr } = await this.git.run(grepProbeArgs(text, each), { cwd, probe: true });
      if (cancelled) return each;
      if (exitCode === 0) {
        syntax = each;
        break;
      }
      if (!patternRefused(stderr)) unknown ??= each;
    }
    if (unknown !== null) return syntax ?? unknown;
    this.askedSyntax = { text, syntax };
    return syntax;
  }

  private readonly pageSignal = (): AbortSignal =>
    (this.stepSignal ? AbortSignal.any([this.pageAbort.signal, this.stepSignal]) : this.pageAbort.signal);

  /** Stops the reads of the pages of one reload; a change of the filter does, and the next reload makes a new one. */
  private pageAbort = new AbortController();
  /** Whether the first page came from the index: the next ones do too, or the list starts again. */
  private fromIndex = false;

  /** The `--skip` route for one root: one `git log` for one page. */
  private async pagedRecords(root: string, query: GraphQuery, signal: AbortSignal): Promise<GraphRecord[]> {
    if (signal.aborted) return [];
    const splitter = new GraphSplitter();
    const records: GraphRecord[] = [];
    const result = await this.git.run(graphArgs(query), {
      cwd: root, onStdout: (chunk) => records.push(...splitter.push(chunk)), signal,
    });
    // The rest is a whole commit only when git ended well.
    return result.exitCode === 0 ? [...records, ...splitter.end()] : [];
  }

  /**
   * Every ref tip the walk starts from, in scope, as one string to compare.
   *
   * Every ref, as `--all` walks them, not only branches and tags, less the refs the walk leaves out: the two must agree,
   * or a move of a ref that is drawn goes unseen.
   */
  private async refTips(repositories: readonly Repository[]): Promise<string> {
    const show = read<boolean>('log.showAgentCheckpoints') === true;
    const tips = await Promise.all(repositories.map((repository) => this.git.text(
      ['for-each-ref', '--format=%(objectname) %(refname)'], { cwd: repository.root })));
    return tips.map((listed) => listed.split('\n').filter((line) => !isHiddenRef(line.slice(line.indexOf(' ') + 1), show)).join('\n')).join('\0');
  }

  /** The tips the rows on screen were drawn against. */
  private drawnTips = '';

  /** REQ-LOG-122: each repository's branches with an upstream, read when the Log reloads. */
  private tracking = new Map<string, Tracking[]>();
  /** REQ-LOG-122: incoming commit → the upstream it is incoming from, for every shown branch. */
  private incoming = new Map<string, string>();

  /** REQ-BLM-034: the commits the ignore-revs files of the repositories in scope list, read when the Log reloads. */
  private ignored: ReadonlySet<string> = new Set();

  private async readIgnored(repositories: readonly Repository[]): Promise<void> {
    const sets = await Promise.all(repositories.map((repository) => ignoredIn(this.repositories.git, repository.root)));
    this.ignored = new Set(sets.flatMap((set) => [...set]));
  }

  private async readIncoming(repositories: readonly Repository[]): Promise<void> {
    const tracking = new Map<string, Tracking[]>();
    const incoming = new Map<string, string>();
    for (const repository of repositories) {
      const listed = parseUpstreams(await this.git.text(UPSTREAMS_ARGS, { cwd: repository.root }));
      tracking.set(repository.root, listed);
      for (const each of listed.filter((candidate) => candidate.behind)) {
        const hashes = await this.git.text(incomingArgs(each), { cwd: repository.root });
        for (const hash of hashes.split('\n').map((line) => line.trim()).filter(Boolean)) {
          if (!incoming.has(hash)) incoming.set(hash, upstreamName(each.upstream));
        }
      }
    }
    this.tracking = tracking;
    this.incoming = incoming;
  }

  /**
   * A page that throws leaves no Log stuck busy. `loadPage` sends `busy: true` and,
   * at its end, `busy: false`; a throw in between (a git that could not be spawned, a page that
   * would not parse) would leave the page busy and empty for good, with the rejection swallowed by
   * the work chain. So the error is written to the output channel and the header, busy clears,
   * and the next refresh tries again.
   */
  private async load(skip: number, quiet = false, atLeast = 0): Promise<void> {
    try {
      await this.loadPage(skip, quiet, atLeast);
      if (this.failed !== undefined) {
        this.failed = undefined;
        this.showShallow();
      }
    } catch (error) {
      this.failed = localise(logCouldNotLoad(String(error instanceof Error ? error.message : error)));
      this.repositories.warn(this.failed);
      this.send({ kind: 'busy', busy: false });
      this.showShallow();
    }
  }

  /** What the last page's failure was, for the header; cleared by one that loads. */
  private failed: string | undefined;

  private chips(): { dimension: string; label: string }[] {
    return filterChips(this.filters).map((chip) => ({ dimension: chip.dimension, label: localise(chip.label) }));
  }

  private async loadPage(skip: number, quiet = false, atLeast = 0): Promise<void> {
    const scoped = this.scoped();
    const repository = scoped[0];
    if (!repository) {
      this.send({ kind: 'graph', rows: [], width: 0, more: false });
      const withheld = this.repositories.withheldNotice();
      this.send({ kind: 'filters', chips: this.chips(), empty: false, ...(withheld ? { withheld: { text: withheld.text, button: withheld.button } } : {}) });
      return;
    }

    // The reload's own: a change of the filter since that reload began ends this load, and it starts no git with the new one.
    const step = this.stepSignal;
    const changed = this.pageAbort.signal;
    const signal = this.pageSignal();
    const settings = this.settings();
    // Read once per reload, not per page: what is incoming changes with a fetch, which reloads.
    // The highlighters' answers likewise (`rev-list <branch>` was 1.33 s per page on the
    // reference repository): a commit, a checkout and a toggled highlighter all reload.
    // They are repository-wide — my identity, the current branch's commits, what `git cherry`
    // said — and there is one set of them. The first in scope is the one they are about; a row
    // from another repository simply matches none of them, which is the honest result rather
    // than a wrong highlight.
    if (skip === 0) {
      // Whichever route this reload takes — an indexed filter goes by hash, not by stream —
      // the stream drawn for the previous one ends here.
      this.closeStream();
      this.signatures.reset();
      this.rootOf.clear();
      [this.drawnTips] = await Promise.all([this.refTips(scoped), this.readIncoming(scoped), this.readIgnored(scoped),
        this.refreshHighlightInputs(repository.root, repository.state.branch ?? undefined)]);
    }
    const limit = Math.max(read<number>('log.initialPageSize') ?? 500, atLeast);
    if (changed.aborted) return;
    if (!quiet) this.send({ kind: 'busy', busy: true });

    // One repository keeps git's own `--skip`; several cannot, because `--skip=N` skips N
    // commits *per repository* and the merged order's Nth commit is a different thing. See
    // `mergePages`.
    const single = scoped.length === 1;
    const pageStarted = performance.now();

    // REQ-PERF-006: the index answers a filtered view without a walk. `git log --grep` over
    // 250 000 commits is ~1 130 ms and a commit-graph does not help it — the graph holds
    // topology, not messages — so this is the only route to the budget. It applies to one
    // repository only: the index is per repository, and merging two indexed answers is the
    // combined view's problem rather than the fast path's.
    const indexed = single && (skip === 0 || this.fromIndex) ? await (this.index?.matchingFor(repository, this.filters) ?? null) : null;
    if (changed.aborted) return;
    // The index has no answer for the rest of its own list (a ref moved, or the filter ran past its limit): a page of git
    // is no continuation of it.
    if (skip > 0 && this.fromIndex && indexed === null) return this.loadPage(0, true, skip + limit);
    this.fromIndex = indexed !== null;
    const syntax = indexed === null ? await this.grepSyntax(repository.root) : 'extended';
    if (changed.aborted) return;
    const queryFor = (each: Repository) => ({
      order: settings.order,
      firstParentOnly: settings.firstParentOnly,
      noMerges: settings.noMerges,
      limit: single ? limit : skip + limit,
      skip: single ? skip : 0,
      // The signature filter is applied to what the page returned, so only it needs `%G?`.
      signatures: this.filters.signatures.length > 0,
      showAgentCheckpoints: read<boolean>('log.showAgentCheckpoints'),
      ...(syntax === null ? {} : { syntax }),
      // REQ-LOG-122: a branch-filtered Log draws the filtered branches' incoming commits too.
      filters: this.filters.branches.length === 0 ? this.filters : {
        ...this.filters,
        branches: [...this.filters.branches, ...upstreamsFor(this.filters.branches, this.tracking.get(each.root) ?? [])],
      },
    });
    // A commit that could not be read is taken at once, so that it does not hold back the ones behind it.
    const dateOf = (record: GraphRecord) => record.length === 0 ? '9999-12-31' : record[GRAPH_FIELDS.indexOf(settings.preferCommitDate ? 'commitDate' : 'authorDate')] ?? '';

    // Several roots, no index — one parked stream per repository, merged head by head like
    // the paged route below, which a page that does not continue the stream falls back to.
    let streamedRows: { record: GraphRecord; root: string }[] | null = null;
    if (!single && syntax !== null && this.streaming && !signal.aborted) {
      const roots = scoped.map((each) => ({ root: each.root, args: streamGraphArgs(queryFor(each)) }));
      const key = roots.map(({ root, args }) => [root, ...args].join('\0')).join('\0\0');
      if (skip === 0) {
        this.closeStream();
        this.multiStream = new MultiStream(this.repositories.git, roots, key, this.streamIdleMs, (root, from, count) =>
          this.pagedRecords(root, { ...queryFor(scoped.find((each) => each.root === root) ?? repository), skip: from, limit: count }, this.pageSignal()));
      }
      if (this.multiStream?.serves(key, skip)) streamedRows = await this.multiStream.take(limit, dateOf);
      else this.closeStream();
    }

    const pages = streamedRows !== null || syntax === null ? [] : await Promise.all(scoped.map(async (each) => {
      if (signal.aborted) return [];
      const splitter = new GraphSplitter();
      const records: GraphRecord[] = [];
      const query = queryFor(each);
      const page = indexed === null ? null : pageOfHashes(indexed, { skip, limit });
      // An indexed answer with nothing in this page is *not* a reason to ask git: the index
      // answered exactly, and the answer was "no more".
      if (page !== null && page.length === 0) return [];
      // One root, no index — the pages come from one parked process instead of a walk each.
      if (single && page === null && this.streaming) {
        return (await this.streamedPage(each.root, query, skip, limit, signal)).map((record) => ({ record, root: each.root }));
      }
      const result = await this.git.run(
        page === null ? graphArgs(query) : hashPageArgs(query, page),
        { cwd: each.root, onStdout: (chunk) => records.push(...splitter.push(chunk)), signal },
      );
      // An empty repository exits non-zero with "does not have any commits yet", which is a
      // state rather than a failure — an empty page, not an error banner, and with several
      // repositories in scope the others still have history to show.
      return result.exitCode === 0
        ? [...records, ...splitter.end()].map((record) => ({ record, root: each.root }))
        : [];
    }));
    // The filter changed meanwhile: its own reload is next.
    if (changed.aborted) return;
    this.send({ kind: 'busy', busy: false });
    // REQ-PERF-011: a page this slow is the moment to offer the cache that would fix it, and
    // the only moment — before it has been measured there is nothing to say, and afterwards
    // the user has moved on. Not awaited: an offer is not part of drawing the page.
    void this.considerCommitGraph(repository, performance.now() - pageStarted);

    const merged = streamedRows ?? (single
      ? pages[0] ?? []
      : mergePages(pages, ({ record }) => dateOf(record), { skip, limit }));

    const legible = merged.filter(({ record }) => record.length > 0);
    if (legible.length < merged.length) this.output?.warn(`The Log leaves out ${merged.length - legible.length} commit(s) that git printed in a form it cannot read.`);
    const parsed = legible.map(({ record, root }) => {
      const at = (name: (typeof GRAPH_FIELDS)[number]) => record[GRAPH_FIELDS.indexOf(name)] ?? '';
      return {
        hash: at('hash'),
        parents: at('parents').split(' ').filter(Boolean),
        author: at('author'),
        authorEmail: at('authorEmail'),
        committer: at('committer'),
        committerEmail: at('committerEmail'),
        date: settings.preferCommitDate ? at('commitDate') : at('authorDate'),
        refs: parseDecoration(at('refs')),
        // REQ-LOG-115: `null` for an unsigned commit, which is nearly every commit
        // everywhere, so the row carries no mark rather than a mark meaning "not signed".
        signature: signatureBadge(at('signature').trim()),
        subject: at('subject'),
        root,
      };
    });

    /**
     * REQ-LOG-118's signature filter, and **the two seams it would break if applied later**.
     *
     * git has no signature predicate, so this is the one dimension applied to what a page
     * returned rather than to the arguments that fetched it. Where it goes matters twice:
     *
     * - **Before `layout`**, because the graph is a graph. Laying out every commit and then
     *   hiding rows would leave lanes and edges referring to rows that are not there. Filtering
     *   first means the layout is over the survivors — exactly the state a git-side filter
     *   produces, and REQ-LOG-007 already draws an edge to a commit outside the set as a stub.
     * - **After the page count is taken**, below. `loaded` is the cursor `--skip` resumes from
     *   and `more` is whether git had a full page to give, so both must count what *git*
     *   returned. Deriving either from the survivors would re-fetch commits already seen, and
     *   would stop paging the moment a page happened to contain no verified commit.
     */
    const returned = merged.length;
    // REQ-LOG-137: the filter judges a commit the user's own keyring could not check by the private one.
    if (this.filters.signatures.length > 0 && this.repositories.git.hasPrivateKeyring()) {
      for (const root of new Set(parsed.filter((commit) => commit.signature === 'unknown').map((commit) => commit.root))) {
        const unknown = parsed.filter((commit) => commit.root === root && commit.signature === 'unknown');
        for (let at = 0; at < unknown.length; at += MAX_SIGNATURE_LOOKUP) {
          const chunk = unknown.slice(at, at + MAX_SIGNATURE_LOOKUP);
          const codes = await privateCodes(this.repositories.git, root, chunk.map((commit) => commit.hash));
          for (const commit of chunk) if (codes.has(commit.hash)) commit.signature = signatureBadge(codes.get(commit.hash)!);
        }
      }
    }
    const visible = this.filters.signatures.length === 0
      ? parsed
      : parsed.filter((commit) => matchesSignature(commit.signature, this.filters.signatures));

    // REQ-LOG-008: like the signature filter, before `layout`, so the lanes are drawn over
    // the rows that remain. Within this page: a run crossing into the next is left alone.
    const { shown, collapsedUnder } = settings.collapseLinearBranches
      ? collapseRuns(visible) : { shown: visible, collapsedUnder: new Map<string, number>() };

    const placed = layout(shown);
    const rootIndex = new Map(settings.repositories.map((repository, index) => [repository.root, index]));
    const rows: GraphRow[] = placed.rows.map((row, index) => {
      const commit = shown[index]!;
      const collapsed = collapsedUnder.get(commit.hash);
      const root = rootIndex.get(commit.root);
      const incoming = this.incoming.get(commit.hash);
      return {
        ...(incoming !== undefined ? { incoming, incomingLabel: vscode.l10n.t('incoming from {0}', incoming) } : {}),
        ...(this.ignored.has(commit.hash) ? { ignoredLabel: vscode.l10n.t('ignored by blame') } : {}),
        ...(row.undrawn !== undefined ? { undrawnLabel: localise(message('{0} {0,choice,1#parent|2#parents} not drawn', row.undrawn)) } : {}),
        ...(collapsed !== undefined ? { collapsed } : {}),
        ...(root !== undefined ? { root } : {}),
        hash: row.hash,
        lane: row.lane,
        edges: row.edges,
        subject: commit.subject,
        author: commit.author,
        authorEmail: commit.authorEmail,
        committer: commit.committer,
        committerEmail: commit.committerEmail,
        // REQ-LOG-040: computed here, where the repository-wide answers (my identity, the
        // current branch's commits, what `git cherry` said) are already in hand.
        highlights: highlightersFor(
          {
            commit: { hash: row.hash, authorEmail: commit.authorEmail, parents: commit.parents },
            myEmail: this.myEmail,
            currentBranchCommits: this.currentBranchCommits,
            alreadyCherryPicked: this.alreadyCherryPicked,
          },
          this.highlighters,
        ),
        date: commit.date,
        refs: commit.refs,
        // REQ-LOG-115: on the row only when the page asked git (the signature filter); otherwise
        // absent, and the webview asks for the rows it shows (`lookUpSignatures`).
        ...(this.filters.signatures.length > 0 ? { signature: commit.signature } : {}),
      };
    });

    // Appended, not replaced. An assignment would discard the first page with the second:
    // after one scroll `goTo`, `reveal` and the details lookup would read a list holding only
    // the rows most recently appended, and a commit the user had scrolled past would be
    // reported as not loaded. The accumulation is also what REQ-PERF-003 bounds ("fully
    // scrolled").
    // The real parents, not the collapsed ones: the details and the diff ask about a commit's
    // actual history.
    const realParents = new Map(visible.map((commit) => [commit.hash, commit.parents]));
    const page = shown.map((commit) => ({ hash: commit.hash, parents: realParents.get(commit.hash) ?? commit.parents, root: commit.root }));
    // In place: a spread copies every loaded commit for every page (1 196 ms for 250 000).
    // One flat model, its parents as indices; appended in place, as the array is.
    if (skip === 0) this.commits.reset();
    this.commits.append(page);
    for (const commit of page) this.rootOf.set(commit.hash, commit.root);
    // REQ-LOG-032: an empty result under a filter is a distinct state from an empty
    // repository, and the pane must be able to tell the user which it is looking at.
    this.send({
      kind: 'filters',
      chips: this.chips(),
      empty: rows.length === 0 && hasAnyFilter(this.filters),
      ...(syntax === null ? { reason: localise(notReadByGit()) } : step?.aborted && this.stalled !== undefined ? { reason: this.stalled } : {}),
      // REQ-GIT-005: no commits yet is a state, not an error and not an empty filter.
      // `emptyRepositoryMessage` had no caller, so this pane said nothing at all.
      ...(() => {
        if (rows.length > 0 || hasAnyFilter(this.filters)) return {};
        const unborn = this.scoped().find((repository) => repository.state.unbornBranch !== null);
        return unborn ? { unborn: localise(emptyRepositoryMessage(unborn.state)) } : {};
      })(),
    });
    // `returned`, not `rows.length`: see the signature filter above for why the cursor counts
    // what git gave rather than what survived.
    this.loaded = skip + returned;
    this.shown = skip === 0 ? visible.length : this.shown + visible.length;
    // REQ-LOG-030: sent in slices, because one message could not hold a large page.
    //
    // Measured on the 250 000-commit reference repository with `log.initialPageSize` at
    // 10 000: `postMessage` rejected with `RangeError: Invalid string length` — VS Code
    // serialises the message with `JSON.stringify`, and the whole page exceeded what a single
    // string can hold. The rejection was discarded, so the log simply stopped updating and
    // said nothing. The rows are the same rows; only the number of messages changes, and the
    // first slice is a `graph` while the rest append to it, which is the protocol the webview
    // already implements for paging.
    // Each slice goes without the pass-through segments the row above implies (26 MB to 0.2 MB under 400
    // open branches); the page puts them back (`unpackEdges`). Each slice is packed on its own, so it stands alone.
    let first: GraphRow[] = [];
    for (let sent = 0; sent < rows.length || sent === 0; sent += ROWS_PER_MESSAGE) {
      const slice = packEdges(rows.slice(sent, sent + ROWS_PER_MESSAGE));
      if (sent === 0) first = slice;
      this.send({
        kind: skip === 0 && sent === 0 ? 'graph' : 'appendGraph',
        ...(skip === 0 && sent === 0 && quiet ? { keep: true } : {}),
        rows: slice,
        width: placed.width,
        // Only the last slice may claim there is more, or the webview asks for the next page
        // while this one is still arriving.
        more: sent + ROWS_PER_MESSAGE >= rows.length && returned === limit,
      });
    }
    /**
     * REQ-LOG-119: and *then* ask the host, with the rows already on screen.
     *
     * Not awaited, which is the requirement in its own words — "MUST NOT block a page of log
     * on a request". Everything about whether to ask at all lives in `HostVerification`; from
     * here it is one call that usually does nothing: off by default, silent about credentials,
     * and answering from its cache when the rows have been seen before.
     */
    void this.annotateFromHost(repository, rows.map((row) => row.hash));

    // REQ-LOG-120: what the next `ready` paints before git has answered. The first page only,
    // because that is the screen the view opens on; kept as it was sent, packed.
    if (skip === 0) {
      this.lastPage = {
        rows: first,
        width: placed.width,
        scope: this.scopeKey(),
      };
    }

    // REQ-PERF-001, stamped once: a refresh re-sends `graph`, and first paint happens once.
    if (this.firstPaintMs === undefined && this.resolvedAt !== undefined && skip === 0) {
      this.firstPaintMs = performance.now() - this.resolvedAt;
    }
  }
}
