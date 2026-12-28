import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { registerDiagnostics, reportState, diagnostics } from './diagnostics';
import { KeyLabels } from './keys';
import { planHunk } from './core/patch/hunk-plan';
import { localise } from './l10n';
import { rollbackFile, rollbackRows } from './commit/rollback-rows';
// `phrase`: inside `activate`, a local `message` (the commit message editor) shadows the import.
import { message, message as phrase } from './core/l10n/message';
import { ContextKeyPublisher } from './context-keys';
import { onDidChange, read, protectedBranchPatterns, folderScope } from './settings';
import type { ContextKeyValues } from './core/context-keys';
import { ignoredGitPaths, resolveGitPath, offerStart, reportResolutionFailure } from './git/locator';
import { GitExecutor, type PlannedRead } from './git/executor';
import { workingEntry } from './git/working-tree';
import { RegistryStore } from './repository/registry-store';
import { resolveAt, samePath } from './core/repository/discovery';
import { nodeFileSystem } from './repository/filesystem';
import { FolderTrust, real } from './repository/folder-trust';
import { RepositoryManager, type Repository } from './repository/manager';
import { mergeableConflicts } from './views/changes-action';
import {
  shallowWarning, historySignals, historyCouldHaveChanged, type HistorySignal,
} from './core/repository/state';
import { mapWithConcurrency } from './core/workspace/pool';
import { conflictedEntries } from './core/repository/status';
import { describeOperation, operationSummary } from './core/repository/operation';
import { RefusedReads } from './notify/refused-reads';
import { redactedLog } from './console/redacted-log';
import { GitConsole } from './console/git-console';
import { RepositoriesView } from './views/repositories';
import { repositoryNames } from './theme/repository-colour';
import { Scalar } from './scalar';
import { sweepSandboxes } from './review/sandbox';
import { blameOfRevision, revisionBlames } from './blame/revision-blame';
import type { BlameSource } from './core/blame/revision';
import { ScopeHolder } from './workspace/scope-holder';
import { repositoriesInScope, scopeOf, worktreeScope } from './core/workspace/scope';
import { RewriteMarks } from './rewrite/marks';
import { readHeader } from './conflicts/header';
import { ChangesView, ChangeDecorationProvider } from './views/changes';
import { ChangesPage } from './views/changes-page';
import { StashesView, type StashFileNode } from './views/stashes';
import { stashedChange, stashedWithLocal } from './stash/compare';
import { onDidChangeFocusedPage } from './views/page-focus';
import { FileIcons } from './views/file-icons';
import { isPartlyStaged, rowIdOf } from './core/changes/rows';
import { registerMenuCommand, registerPageCommand, setHistoryMenu } from './log/menu-commands';
import { IgnoreActions } from './ignore/ignore-file';
import { filesIn, repositoryPathOf } from './core/changes/tree';
import { filesToWalk } from './core/changes/walk';
import { entriesFor, changeCount } from './core/changes/from-status';
import { diffPairOf } from './diff/tabs';
import { DiffProvider } from './diff/content';
import { registerComparisons } from './diff/comparisons';
import { Comparisons } from './compare/comparisons';
import { ComparePage } from './compare/compare-page';
import { registerNewRepository } from './repository/new-repository';
import { HiddenChanges, hiddenOf } from './commit/hidden';
import { hiddenDescription } from './core/changes/hidden';
import { IncomingMarks } from './views/incoming-marks';
import { incomingCopies } from './git/incoming';
import { suggestedPattern } from './core/changes/incoming';
import { applyCommitChange, PartialStaging, refuseChangedBytes, refuseFiltered, unsavedEditorOf as unsavedBuffer, type Seen } from './patch/partial';
import { CommitMessageEditor } from './commit/message-editor';
import { keepFindHistoryIn } from './diff/find-history';
import { MessageView } from './commit/message-view';
import { CommitMessageGenerator } from './commit/generate';
import { isProtected } from './core/commit/amend';
import { CommitRunner } from './commit/execute';
import { QuickDiff } from './gutter/quick-diff';
import { ChangeActions } from './gutter/changes';
import { SCHEME, HEAD, INDEX, WORKING, reasonFor, type Revision } from './core/diff/revision';
import { COMPARISON_SIDES, type ComparisonId } from './core/changes/staging';
import type { TreeNode } from './core/changes/tree';
import type { ChangeStatus } from './core/changes/decoration';
import { rangeFromInvocation, type LineRange } from './core/gutter/line-change';
import { Fetcher } from './sync/fetch';
import { Puller } from './sync/pull';
import { Updater } from './sync/update';
import { Pusher } from './sync/push';
import { commitLines, pushedBranch } from './core/sync/push';
import { BranchesPopup } from './branches/popup';
import { BranchCreator } from './branches/create';
import { Checkout } from './branches/checkout';
import { ActiveThemeService } from './theme/active-theme';
import { CompanionClient } from './theme/companion-client';
import { SignatureTrust } from './log/signature-trust';
import { GrammarRegistry } from './theme/grammars';
import { TokenService } from './theme/tokens';
import { SideBySideDiff } from './diff/side-by-side';
import { documents, liveDocument } from './diff/local-files';
import { Everywhere } from './diff/everywhere';
import { viewSwitchCommands } from './diff/view-switch';
import { FirstRun, manifestAt } from './views/first-run';
import { branchTargets } from './branches/all-roots';
import { BranchRemover } from './branches/remove';
import { BranchManagement } from './branches/manage';
import { runChange, runCreate, sparseState, type AskAddress, type CreateOutcome } from './branches/worktree-create';
import type { ChangeForm } from './core/branches/sparse-change';
import type { CreateForm } from './core/branches/worktree-create';
import { WorktreesView, type WorktreeRow } from './branches/worktrees';
import { BranchListView, asBranchArgument, isListedBranch, type BranchListNode } from './branches/branch-list';
import { BranchesPage, WorktreesPage } from './branches/branch-pages';
import { rowArguments, type RowOwner } from './core/tree-page';
import { actedOn, branchNameToCopy, copiedNames, fetchBranchArgs, revisionOf } from './core/branches/list';
import { GraphView } from './log/view';
import { CommitIndexer } from './log/indexer';
import { HistoryView } from './history/view';
import { RevisionFileSystem } from './history/revision-fs';
import { RemoteLinks } from './history/remote';
import { PullRequests } from './history/pull-request';
import { registerBlame, type BlameAnnotations } from './blame/annotations';
import { addToIgnoreRevsFile } from './blame/ignore-revs';
import { ThreeWayView } from './diff/three-way';
import { WordWrap } from './diff/word-wrap';
import { EditorKeys } from './diff/editor-keys';
import { StagedFollow } from './diff/staged-follow';
import { ExternalTools } from './diff/external-tools';
import { IGNORE_POLICIES, IGNORE_POLICY_LABELS, surfaceStateKey } from './core/diff/options';
import { ConflictOperations, sweepKeptRefs } from './conflicts/operations';
import { discardedBy, keepDiscarded } from './conflicts/discarded';
import { StashOperations } from './stash/operations';
import { operationsPopup, POPUP_TITLE } from './core/commands/operations-popup';
import { MergeEditor } from './conflicts/merge-editor';
import { fullRefFor, refNameOf, REF_CHIP_ACTIONS } from './core/log/commit-menu';
import type { BranchRef } from './core/branches/popup';
import { Publisher } from './sync/publish';
import { ConflictLenses } from './conflicts/lenses';
import { markerSizeAt } from './conflicts/marker-size';
import { DiffLenses } from './diff/lenses';
import { parseConflicts, resolvedLines, isResolution, type Resolution } from './core/conflicts/markers';
import { RewriteOperations } from './rewrite/operations';
import { RebaseEditor } from './rewrite/rebase-editor';
import { Sequencer } from './sequencer/sequencer';
import { ApplyOperations } from './apply/apply';
import { StatusBar } from './statusbar/status-bar';
import { operationArgs } from './core/repository/operation';
import { repositoryRootOf, invocationTargets } from './core/workspace/scope';
import { applyArgs, PATCH_SOURCE_OPTIONS } from './core/patch/apply';
import { decodeQuery, diffSpecs, END_OF_OPTIONS } from './core/diff/revision';
import {
  actionFor, ancestryArgs, alreadyMessage, hunkVerdict,
} from './core/diff/hunk-direction';
import { isCommitHash } from './core/log/menu';
import { remoteCommitHash, remoteLocation } from './core/history/remote-url';
import { commitDiffRevisions } from './core/log/files';
import { containedPath } from './core/git/containment';
import { failed, gitReason, printable, withoutPeriod } from './core/git/delimited';
import { testDeadline } from './core/git/deadline';
import { arrangeOnce, linkContainers, resetLayout } from './layout';
import { refuseWhenUntrusted, resolveRepository, abortOn, resolveRef } from './git/operations';
import { localChangeDiffs } from './git/local-changes';
import { SwitchPage } from './branches/switch-page';
import { WorktreePage } from './branches/worktree-page';
import { ReviewPanel } from './review/panel';
import { fileDiffSides } from './core/review/page';
import { ReviewModeSwitch } from './review/mode';
import { gitProgress, safeWindow, STATE_VIEWS, viewProgress } from './notify/messages';
import { askEither, changedMeanwhile } from './notify/question';
import type { Asking } from './core/question';
import { diskNow, onDisk, repositoryNow, unchanged } from './commit/files-now';
import { namedPath } from './core/commit/rollback';
import { REFRESH_STATUS_ARGS } from './core/git/invocation';
import { adviseGitSecurity } from './git/security-advice';

/**
 * Extension entry point.
 *
 * Activation is lazy (REQ-ARC-040): `onStartupFinished` plus `workspaceContains:.git`,
 * never `*`.
 */

/** The one executor every surface shares, built from the resolved git path. */
let executor: GitExecutor | undefined;
let repositories: RepositoryManager | undefined;

function getExecutor(): GitExecutor {
  if (!executor) throw new Error('GongJuBao is not activated, or no git executable was found.');
  return executor;
}

/**
 * What `activate` hands back.
 *
 * Small on purpose. Tier 2 drives the extension through the same objects the views do —
 * a test that reached past them would be testing a private path no user can take — and
 * this is the only way into them from outside the host.
 */
export interface GongJuBaoApi {
  /** The snapshot Dump Diagnostics writes. */
  readonly diagnostics: () => Record<string, unknown>;
  /** Shortens the git deadline for IT-GIT-041; undefined unless VS Code runs this as a test host. */
  readonly setGitDeadline: ((ms?: number) => void) | undefined;
  /** The kept-entry store made again, as a window reload makes it; undefined unless VS Code runs this as a test host. */
  readonly reloadConflictMemory: (() => void) | undefined;
  /** The context keys as last published, for tier 2 (what a `when` clause sees). */
  readonly contextKeys: () => Readonly<ContextKeyValues>;
  readonly repositories: RepositoryManager;
  readonly changes: ChangesView;
  /** REQ-CMT-090: the Changes view as a webview page over `changes`. */
  readonly changesPage: ChangesPage;
  /** REQ-GIT-060/061: Scalar, so a test can detect it again under its isolated environment. */
  readonly scalar: Scalar;
  /**
   * Per-line blame of a revision, or since a merge base, for the comparison columns.
   * Exposed so tier 2 holds it against the real git.
   */
  readonly blameOfRevision: (root: string, path: string, source: BlameSource) => ReturnType<typeof blameOfRevision>;
  /**
   * The log, for the four budgets stated against the `large` reference repository.
   *
   * The same object the webview provider is registered with — REQ-PERF-001's first paint
   * and REQ-PERF-003's fully-scrolled heap are properties of *this* view, and a test that
   * built its own would be measuring something no user opens.
   */
  readonly graph: GraphView;
  /**
   * Blame, for REQ-PERF-007's budget.
   *
   * Exposed for the same reason as `graph` and one more: `annotate` is reached through a
   * `registerTextEditorCommand`, which resolves its promise when the edit applies rather
   * than when the handler finishes, so `executeCommand` cannot be timed.
   */
  readonly blame: BlameAnnotations;
  /**
   * The History view, for REQ-HIS-030.
   *
   * Its rows are the only honest evidence that selecting a file in the log re-targeted it —
   * a test that merely checked the command did not throw would pass against a view still
   * showing the previous file.
   */
  readonly history: HistoryView;
  /** REQ-CMT-084: the message view, for tier 2, which cannot type into a webview. */
  readonly messageView: MessageView;
  /**
   * The repository scope, for REQ-TW-021.
   *
   * Which repositories a surface is reading is the whole of that requirement, and the
   * selection that decides it lives in a tree — which no tier below 3 can click. Exposing the
   * holder lets tier 2 set the scope the view actually consults, rather than a copy of it.
   */
  readonly scope: ScopeHolder;
  /** REQ-BRN-060: the Worktrees view, so a test can read the rows it would draw. */
  readonly worktrees: WorktreesView;
  /** REQ-BRN-061/064: what Create Worktree runs for a form, so tier 2 drives it without the page. */
  readonly createWorktree: (form: CreateForm, ask?: AskAddress) => Promise<CreateOutcome[]>;
  /** REQ-BRN-069: what Change Sparse Folders… reads and what Apply runs, so tier 2 drives them without the page. */
  readonly sparseState: (path: string) => Promise<{ sparse: boolean; listed: string[] }>;
  readonly changeSparse: (form: ChangeForm, ask?: AskAddress) => Promise<CreateOutcome[] | { refused: string[] }>;
  /** REQ-LOG-106: its page, so a test chooses a row as a click does (`reveal` with `select`). */
  readonly worktreesTree: WorktreesPage;
  /** REQ-BRN-080…083: the Branches view and its page, so tier 2 reads its rows and chooses them. */
  readonly branchList: BranchListView;
  readonly branchListTree: BranchesPage;
  /** REQ-DIF-114: the Compare view's comparisons and its page, so tier 2 reads its roots and rows. */
  readonly comparisons: Comparisons;
  readonly comparePage: ComparePage;
  /** REQ-TW-013: the Repositories view, so a test can read the rows its search leaves. */
  readonly repositoriesView: RepositoriesView;
  /** REQ-CMT-100: the never-shown view whose badge is the activity bar's count. */
  readonly changeCount: vscode.TreeView<vscode.TreeItem>;
  /** The commit index, for REQ-PERF-006's budget — which is stated with one built. */
  readonly index: CommitIndexer;
  /** REQ-SYN-002, REQ-EDT-013: one automatic-fetch period, without waiting for its clock. */
  readonly fetcher: Fetcher;
  /** REQ-DIF-070…073: the side-by-side comparison, whose page a test stands in for. */
  readonly sideBySide: SideBySideDiff;
  /** REQ-DIF-058: the active theme's TextMate rules, which the views' syntax colours come from. */
  readonly tokenTheme: ActiveThemeService;
  /** REQ-DIF-058: a document's syntax colours by range, which the views paint. */
  readonly tokens: TokenService;
  /** REQ-ARC-045: the WSL companion's client; `forceRemote` lets a local test host ask it as WSL would. */
  readonly companion: CompanionClient;
  /** REQ-LOG-137: the extension's own signature keys; tier 2 waits on `ready()`. */
  readonly signatureTrust: SignatureTrust;
  /** REQ-SET-040: the review mode's status-bar item, its text read by tier 2. */
  readonly reviewMode: ReviewModeSwitch;
  /**
   * REQ-SET-020: the first-run questions, which a test asks against its own state. `version` stands in for the
   * extension's own, so a test can be an update, and `host` for `env.remoteName` (IT-SET-041).
   */
  readonly firstRunFor: (state: vscode.Memento, version?: string, host?: string) => FirstRun;
  /** REQ-DIF-092: the three-column view, and the follower a test waits on. */
  readonly threeWay: ThreeWayView;
  readonly stagedFollow: StagedFollow;
  /** REQ-DIF-055: the keys the views name and the bindings that collide with them, read live. */
  readonly keys: KeyLabels;
  /** REQ-CNF-042: the merge view; `receive` is its page's half of the protocol. */
  readonly mergeEditor: MergeEditor;
  /** The rebase editor, whose plan a tier-2 test stands in for (its page is out of reach). */
  readonly rebaseEditor: RebaseEditor;
  /** REQ-BRN-025: the switch page, whose `open` a tier-2 test answers (its page is out of reach). */
  readonly switchPage: SwitchPage;
  /**
   * Resolves when the first discovery and status refresh have landed (REQ-PERF-004).
   *
   * `activate` starts that work and does not wait for it, so activation is not the length
   * of a `git status` on the user's largest repository. Nothing in the UI needs it to have
   * finished — every view renders empty and refreshes on `onDidChange` — but a *test* does,
   * because "the repositories are not discovered yet" and "the repository is not there" look
   * identical from outside.
   */
  readonly ready: Promise<void>;
  /**
   * How long `activate` took, in milliseconds (REQ-PERF-004's 200 ms budget).
   *
   * Measured here because VS Code's own figure — the one `code --status` prints — is not
   * reachable from inside the host, and a budget nothing measures is a budget nobody keeps.
   * It covers the body of `activate` and not the module load before it, so it is a *lower*
   * bound on what a user waits for; the gap is the bundle being required, which
   * `code --status` is still the only way to see.
   */
  readonly activationMs: number;
  /**
   * REQ-TEL-005: where VS Code writes this extension's log, the `GongJuBao` output channel among
   * it. An output channel cannot be read back through the API; its log file can, so a test can
   * see that an error reached it.
   */
  readonly logUri: vscode.Uri;
  /** The gutter's own quick-diff provider, on only where the built-in Git draws no markers. */
  readonly quickDiff: QuickDiff;
}

/**
 * REQ-LOG-112 and REQ-APL-024: one file's part of one commit, reverted or applied, into the
 * working tree only.
 *
 * `git show <commit> -- <path>` is the change that commit made to that path; applying it in
 * reverse undoes exactly that, and applying it forwards brings exactly that onto this branch —
 * The reference implementation's Revert Selected Changes and Apply Selected Changes, one file at a time. It is
 * **checked before it is applied**: `git apply --check` reports whether the patch would fit,
 * and a file the user has since edited is told about rather than overwritten. That refusal is
 * the requirement's constraint and the reason this is not a one-liner.
 *
 * Nothing is staged and nothing is committed. The result is an unstaged working-tree change
 * the user can review, keep or discard, which is what REQ-DIF-043 requires of every partial
 * apply in this extension. (`git checkout <commit> -- <path>`, which two unused helpers once
 * built for this, replaces the whole file and stages it: other local changes lost.)
 */
async function fileChangesAtCommit(
  manager: RepositoryManager,
  hash: string,
  path: string,
  direction: 'revert' | 'apply',
  preferred?: string,
  page?: Asking,
): Promise<void> {
  if (!isCommitHash(hash) || containedPath(path) === null) return;
  const repository = await repositoryOfCommit(manager, hash, preferred);
  if (!repository) return;

  const patch = await manager.git.text(
    ['show', ...PATCH_SOURCE_OPTIONS, '--format=', '--end-of-options', hash, '--', path], { cwd: repository.root },
  );
  if (patch.trim() === '') {
    void safeWindow.showInformationMessage(direction === 'revert'
      ? vscode.l10n.t('{0} was not changed by that commit, so there is nothing to revert.', path)
      : vscode.l10n.t('{0} was not changed by that commit, so there is nothing to apply.', path));
    return;
  }

  await applyCommitChange(manager, { root: repository.root, hash, path, patch, reverse: direction === 'revert', lines: false }, page);
}

/**
 * True, and said, when an editor holds unsaved changes to `path`: a `git apply`
 * that writes the file under it is overwritten by the buffer's next save.
 */
function unsavedEditorOf(root: string, path: string): boolean {
  return unsavedBuffer(vscode.Uri.file(join(root, path)), 'writes');
}

/**
 * The two revisions an open diff tab is showing, as `git diff` arguments (REQ-DIF-043).
 *
 * Read off the **tab**, not off the editor: an editor knows its own document and nothing about
 * what it is being compared with, and the hunk to apply is defined by the pair. A side whose
 * scheme is not this extension's is the working tree, which contributes no revision argument —
 * `git diff <rev>` already means "against the working tree".
 *
 * `undefined` when the two sides do not describe one file of one repository, which includes
 * every diff this extension did not open.
 */

/**
 * The editor showing one side of this diff — the active one if it is, otherwise a visible one.
 *
 * Not `activeTextEditor` alone. VS Code 1.133 kept reporting an editor from a multi-file review
 * that had been closed as active while the tab in front was a different diff, so the caret was
 * read from one file and the hunk from another.
 */
function editorShowing(pair: { original: vscode.Uri; modified: vscode.Uri } | undefined): vscode.TextEditor | undefined {
  if (!pair) return undefined;
  const sides = [pair.modified.toString(), pair.original.toString()];
  const shows = (editor: vscode.TextEditor | undefined) => editor !== undefined && sides.includes(editor.document.uri.toString());
  const active = vscode.window.activeTextEditor;
  if (shows(active)) return active;
  return vscode.window.visibleTextEditors.find((editor) => editor.document.uri.toString() === sides[0])
    ?? vscode.window.visibleTextEditors.find(shows);
}

function diffSidesOf(input: unknown):
  { repositoryRoot: string; path: string; specs: { flags: string[]; revs: string[] }; rightRev: string | null; rightIndex: boolean } | undefined {
  const pair = diffPairOf(input);
  if (!pair) return undefined;
  const read = (uri: vscode.Uri) =>
    uri.scheme === SCHEME ? decodeQuery(uri.path, uri.query) : undefined;
  const left = read(pair.original);
  const right = read(pair.modified);
  const known = left ?? right;
  if (!known || known.repositoryRoot === '' || known.path === '') return undefined;
  if (left && right && left.repositoryRoot !== right.repositoryRoot) return undefined;

  // The index is a side too (`--cached`); a side this extension did not open is
  // the working tree. A pair `git diff` cannot express left to right gives no sides.
  const specs = diffSpecs(left?.revision ?? WORKING, right?.revision ?? WORKING);
  if (specs === null) return undefined;
  return {
    repositoryRoot: known.repositoryRoot,
    path: known.path,
    specs,
    // REQ-DIF-045 asks about the *right-hand* side specifically — the one the green lines
    // come from — which `specs` cannot answer: it is a flat list, and a comparison whose
    // left side is the working tree produces a one-element list whose only entry is the
    // right. `null` where that side is not a commit at all.
    rightRev: right && right.revision.kind === 'commit' ? right.revision.rev : null,
    // A hunk of a comparison whose right side is the index is applied to the index.
    rightIndex: right?.revision.kind === 'index',
  };
}

/**
 * Apply or revert one hunk of the diff being reviewed (REQ-DIF-043).
 *
 * A cherry-pick at hunk granularity: the diff on screen
 * names two revisions, `git diff` between them is the patch, and the hunks the cursor touches
 * are the part of it that lands.
 *
 * **The working tree is the only side that may be written**, which is the requirement's own
 * constraint. Nothing is staged and nothing is committed: `git apply` with no `--cached`
 * leaves an unstaged change to review, exactly as the file-level revert above does.
 *
 * Reuses `hunkPatchFor`, which is `parsePatch` + `hunksFromRanges` + `buildFilePatch` — the
 * machinery partial staging already uses. A second implementation of "apply part of a diff"
 * is how the two drift apart, and this project has recorded that twice.
 */
async function applyHunkFromDiff(
  manager: RepositoryManager,
  reverse: boolean,
): Promise<void> {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const sides = diffSidesOf(input);
  const pair = diffPairOf(input);
  const editor = editorShowing(pair);
  if (!editor || !sides || !await manager.serves(sides.repositoryRoot)) {
    void safeWindow.showWarningMessage(
      vscode.l10n.t('Open a diff and put the cursor in the change you want to apply.'));
    return;
  }

  // The caret's line is numbered by the pane it is in: the left pane is the diff's old side.
  // Read as a right-hand number it would point at another line, or at none.
  const side = pair && editor.document.uri.toString() === pair.original.toString() ? 'old' : 'new';
  // The caret where the command was invoked, read before git runs (see `planHunk`).
  const plan = await planHunk(
    sides.path,
    // 1-based and inclusive, which is what `selectionFromRanges` documents. A bare cursor is a
    // one-line range, so "put the caret in the hunk and right-click" works without a selection.
    () => editor.selections.map((selection) => ({ start: selection.start.line + 1, end: selection.end.line + 1 })),
    side,
    async () => {
      let stdout = '';
      const result = await manager.git.run(
        ['diff', ...PATCH_SOURCE_OPTIONS, ...sides.specs.flags, END_OF_OPTIONS, ...sides.specs.revs, '--', sides.path],
        { cwd: sides.repositoryRoot, probe: true, onStdout: (chunk) => (stdout += chunk) },
      );
      return { exitCode: result.exitCode, stdout, stderr: result.stderr };
    },
  );
  if (plan.kind === 'git-failed') {
    void safeWindow.showErrorMessage(vscode.l10n.t(
      'Could not compare the two sides: {1} (git diff exited with {0}).', plan.exitCode, gitReason(plan)));
    return;
  }
  if (plan.kind === 'none') {
    void safeWindow.showInformationMessage(
      vscode.l10n.t('There is no change under the cursor to apply.'));
    return;
  }
  const hunk = plan.patch;
  if (refuseChangedBytes(hunk, sides.path)) return;
  // A part of what a filter made (a pointer, an encrypted text) is no file; and the caret's line in a working file is
  // not the diff's line then.
  const filtered = () => refuseFiltered(manager.git, { root: sides.repositoryRoot, path: sides.path });
  if (await filtered()) return;
  // The working tree is written unless the right side is the index.
  if (!sides.rightIndex && unsavedEditorOf(sides.repositoryRoot, sides.path)) return;

  const run = (args: string[]) =>
    manager.git.run(args, { cwd: sides.repositoryRoot, intent: 'mutate', stdin: hunk });
  // Checked before it is applied, so a working tree that has moved on is told about rather
  // than half-patched — the same discipline as the file-level revert.
  const checked = await run(applyArgs(1, { check: true, reverse, cached: sides.rightIndex }));
  // Cancel on a review page ran nothing and is not an error.
  if (checked.cancelled) return;
  const forwardOk = checked.exitCode === 0;
  // REQ-DIF-046: the reverse check is what tells "already there" from "will not fit", and it
  // is only worth running once the forward one has failed — on the happy path it would be a
  // second git invocation for an answer nobody reads.
  const reversed = forwardOk ? null : await run(applyArgs(1, { check: true, reverse: !reverse, cached: sides.rightIndex }));
  if (reversed?.cancelled) return;
  const reverseOk = reversed?.exitCode === 0;
  const verdict = hunkVerdict(forwardOk, reverseOk);
  if (verdict === 'already') {
    const already = alreadyMessage(reverse ? 'revert' : 'apply');
    void safeWindow.showInformationMessage(vscode.l10n.t(already.message));
    return;
  }
  if (verdict === 'refused') {
    // git's own words: they name the file and the line, which a paraphrase would lose.
    void safeWindow.showErrorMessage(
      vscode.l10n.t('Cannot apply this hunk: {0}.', gitReason(checked)));
    return;
  }
  // Revert This Hunk writes the file on disk and nothing here can undo it, so
  // it asks first, as Rollback does. Apply adds a change the user is reviewing and does not ask.
  if (reverse) {
    const revert = vscode.l10n.t('Revert');
    const picked = await safeWindow.showWarningMessage(
      sides.rightIndex
        ? vscode.l10n.t('Revert this hunk of {0} in the index? The staged change goes, the file on disk stays.', sides.path)
        : vscode.l10n.t('Revert this hunk in {0}? The file on disk changes, and this cannot be undone here.', sides.path),
      { modal: true }, revert);
    if (picked !== revert || await filtered()) return;
  }
  const applied = await run(applyArgs(1, { reverse, cached: sides.rightIndex }));
  if (applied.cancelled) return;
  if (applied.exitCode !== 0) {
    void safeWindow.showErrorMessage(
      vscode.l10n.t('Could not apply this hunk: {0}.', gitReason(applied)));
    return;
  }
  await manager.rescan();
}

/** The Branches and Worktrees pages, whose menus hand a command a row's context rather than its node. */
const rowPages: RowOwner[] = [];

/** A command run from a Branches or Worktrees row's menu: its row and the rows it acts on, as the tree handed them. */
function registerRowCommand(id: string, run: (...args: any[]) => unknown): vscode.Disposable {
  // The Log's menu runs some of these on a ref chip, with the chip's context.
  return registerMenuCommand(id, (...args: unknown[]) => run(...rowArguments(rowPages, args)));
}

export async function activate(context: vscode.ExtensionContext): Promise<GongJuBaoApi | undefined> {
  const activationStarted = performance.now();
  const output = redactedLog(vscode.window.createOutputChannel('GongJuBao', { log: true }));
  context.subscriptions.push(output);

  // REQ-CMD-003: publish the defaults before any menu is evaluated, so no `when` clause
  // is tested against an unset key.
  const contextKeys = new ContextKeyPublisher();
  await contextKeys.initialise();
  // REQ-CMD-031: the keys of a view run while the focus is inside its page.
  context.subscriptions.push(onDidChangeFocusedPage((view) => { void contextKeys.update({ 'gongjubao.focusedPage': view }); }));

  // REQ-SET-011: settings are read at the point of use, so a change needs no reload.
  context.subscriptions.push(
    onDidChange(() => output.debug('Configuration changed; views will re-read on next render.')),
  );

  // REQ-ARC-022: resolve the git executable once, here, rather than per command. A
  // failure names the setting to change instead of a bare "git not found".
  const located = resolveGitPath();
  if (!located.found) {
    // The console shows the same sentence the notification does, localised once here.
    output.error(localise(located.message));
    // Before the message, which waits for an answer. The entries of PATH inside the workspace count once it is trusted.
    context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => void offerStart()));
    await reportResolutionFailure(located.message);
    // No git, so no scan will run: the Changes view must not say it is still looking.
    await contextKeys.update({ 'gongjubao.scanning': false });
    return undefined;
  }
  output.info(`Using git at ${located.path} (from ${located.source}).`);
  for (const line of ignoredGitPaths()) output.warn(line);
  // Review mode: the page answers the executors' gate, git's and Scalar's.
  const reviewPanel = new ReviewPanel(context, () => executor, output);
  // Set Review Mode… and the status-bar item that shows the level.
  const reviewMode = new ReviewModeSwitch();
  context.subscriptions.push(reviewMode);
  // REQ-ARC-041: read at each invocation, not captured — trust is granted at runtime.
  const folderTrust = new FolderTrust(context.globalState);
  executor = new GitExecutor(located.path, undefined, (cwd, ownOrNew) => folderTrust.trusts(cwd, ownOrNew), reviewPanel, (...of) => folderTrust.leavesAlone(...of));

  // REQ-TW-010: every git invocation is recorded, by subscribing once rather than by
  // asking each call site to remember.
  const refusedReads = new RefusedReads(executor, () => void repositories?.rescan());
  const gitConsole = new GitConsole(executor, (cwd) =>
    repositories?.all.find((repository) => repository.root === cwd)?.identity.label ?? '—',
  );
  context.subscriptions.push(gitConsole, refusedReads);
  context.subscriptions.push(
    vscode.commands.registerCommand('gongjubao.showConsole', () => gitConsole.reveal()),
    vscode.commands.registerCommand('gongjubao.clearConsole', () => gitConsole.clear()),
    vscode.commands.registerCommand('gongjubao.copyConsole', async () => {
      const count = await gitConsole.copyToClipboard();
      void safeWindow.showInformationMessage(
        localise(phrase('Copied {0} Git console {0,choice,0#entries|1#entry|2#entries} to the clipboard.', count)),
      );
    }),
  );

  /**
   * REQ-EDT-031: whether the active editor holds a file git is not tracking.
   *
   * Read from the statuses the tree was built from rather than by asking git again: the
   * answer is already known, and a second `git status` per editor switch is not.
   */
  let statusByPath = new Map<string, ChangeStatus>();
  /**
   * Whether blame is showing for a URI, bound after `registerBlame` runs.
   *
   * Late-bound rather than closed over `blame` directly: that is constructed eight hundred
   * lines below this, and the note further down records what a closure over a `const`
   * declared later cost once already — it was legal only by the order of two statements far
   * apart. A function that answers `false` until the real one replaces it cannot be wrong,
   * because there are no annotations before blame exists.
   */
  let blameVisible: (editor: vscode.TextEditor) => boolean = () => false;
  const publishActiveFile = async (): Promise<void> => {
    const editor = vscode.window.activeTextEditor;
    const uri = editor?.document.uri;
    await contextKeys.update({
      'gongjubao.activeFileUntracked':
        uri?.scheme === 'file' && statusByPath.get(uri.fsPath) === 'unversioned',
      // REQ-BLM-020: which of *Annotate* and *Hide Annotations* the line-number menu offers,
      // and whether the copy actions — which act on an annotated line — are there at all.
      'gongjubao.blameVisible': editor !== undefined && blameVisible(editor),
    });
  };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => void publishActiveFile()));


  // REQ-CMT-011: the same badge in the Explorer and on editor tabs, not only in the tree.
  // Built before the handler that feeds it: declared after it, it would sit inside the
  // temporal dead zone until `initialise` fires the first change.
  const decorations = new ChangeDecorationProvider();
  context.subscriptions.push(decorations, vscode.window.registerFileDecorationProvider(decorations));

  // REQ-GIT-001/002/007: discover, persist, and keep up as repositories come and go.
  const manager = new RepositoryManager(new RegistryStore(context.storageUri ?? context.globalStorageUri), executor, output, folderTrust);
  // Kept refs older than 30 days go, once per repository and session.
  const swept = new Set<string>();
  // REQ-PERF-010: the comparison columns' revision blames go when the set of repositories
  // changes; a state refresh (a save, a commit) fires the same event and keeps them.
  let blamedRoots = '';
  context.subscriptions.push(manager.onDidChange((repositories) => {
    const roots = repositories.map((repository) => repository.root).join('\n');
    if (roots !== blamedRoots) revisionBlames.clear();
    blamedRoots = roots;
    for (const repository of repositories) {
      if (swept.has(repository.root) || !manager.git.trusts(repository.root)) continue;
      swept.add(repository.root);
      void sweepKeptRefs(manager.git, repository.root, output);
    }
  }));

  /**
   * REQ-DIF-045: which hunk action the comparison on screen should offer.
   *
   * Bound to the *tab*, not the cursor. The answer depends on the comparison's right-hand
   * side and not on which hunk the caret is in, so this is one `merge-base --is-ancestor`
   * each time the active diff changes rather than one per cursor movement — which is the
   * cost REQ-DIF-046 declines to pay for greying entries out.
   */
  /**
   * What the last probe answered for. One tab switch fires the three events below
   * together, and `onDidChangeTabs` fires for a tab's own state too, so without this each was a
   * `merge-base` process. HEAD is in the key because the verdict is about HEAD's ancestry: a
   * commit made with the diff open must ask again.
   */
  let probedFor: string | undefined;
  const publishHunkAction = async (): Promise<void> => {
    const sides = diffSidesOf(vscode.window.tabGroups.activeTabGroup.activeTab?.input);
    const rightRev = sides?.rightRev ?? null;
    const head = sides ? manager.all.find((each) => each.root === sides.repositoryRoot)?.state.status.branch.oid : undefined;
    const key = sides && rightRev !== null ? `${sides.repositoryRoot}\0${rightRev}\0${head ?? ''}` : undefined;
    if (key !== undefined && key === probedFor) return;
    probedFor = key;
    // Cleared to `none` *before* the probe, not after it. The probe is a git call, and until
    // it answers, the key still holds the previous comparison's verdict — so a right-click in
    // the window between opening a diff and that answer arriving was offered the wrong single
    // entry with no sign anything was pending. `none` offers both, which is merely unhelpful
    // rather than wrong. Reasoned from the sequence rather than observed in a failing test —
    // E2E-DIF-045 looked like it had caught this and had actually caught a stale click of its
    // own, so the window is real but no test here demonstrates it.
    await contextKeys.update({ 'gongjubao.hunkAction': 'none' });
    if (!sides || rightRev === null || !await manager.serves(sides.repositoryRoot)) return;
    const probe = await manager.git.run(
      ancestryArgs(rightRev), { cwd: sides.repositoryRoot, intent: 'read' },
    );
    // The tab may have moved on while git was answering; publishing then would put one
    // comparison's verdict on another's diff, which is the defect above with extra steps.
    const current = diffSidesOf(vscode.window.tabGroups.activeTabGroup.activeTab?.input);
    if ((current?.rightRev ?? null) !== rightRev) return;
    await contextKeys.update({
      'gongjubao.hunkAction': actionFor(rightRev, probe.exitCode === 0),
    });
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => void publishHunkAction()),
    vscode.window.tabGroups.onDidChangeTabs(() => void publishHunkAction()),
    vscode.window.tabGroups.onDidChangeTabGroups(() => void publishHunkAction()),
  );

  /**
   * The repository a row menu was invoked on, or `undefined` from a title bar (REQ-TW-016).
   *
   * Every one of these operations already took an optional repository; only the command
   * registrations threw it away, so the row menu is wiring rather than new behaviour. The
   * *shape check* is the part that is not wiring: the same command ids are invoked from the
   * log with a branch name or a commit hash, and `repositoryRootOf` is what stops one of
   * those being read as a row — see its comment for the two times that has already bitten.
   */
  /** `exactOptionalPropertyTypes` forbids an explicit `undefined`, so the key is omitted. */
  const fetchScope = (repository: Repository | undefined) => (repository ? { repository } : {});

  /** REQ-HIS-004 and REQ-LOG-112 both ask for this; it is one implementation. */
  const openAtRevision = async (hash?: unknown, path?: unknown): Promise<void> => {
    if (typeof hash !== 'string' || typeof path !== 'string') return;
    const repository = await repositoryOfCommit(manager, hash, logRepositoryRoot());
    if (!repository) return;
    const uri = RevisionFileSystem.uriFor(repository.root, hash, path);
    await vscode.window.showTextDocument(uri, { preview: true });
  };

  /**
   * REQ-EDT-054: the Explorer hands over the clicked file, and the answer is *its* repository.
   *
   * One branch, here, rather than a repository argument threaded through twenty-two command
   * registrations: every repository-level command in the Explorer's Git submenu already goes
   * through `invokedOn`, so teaching it to read a URI scopes all of them at once. `locate` is
   * REQ-GIT-031's resolver and answers the **innermost** repository containing a path, which
   * is what a monorepo with sub-repositories needs.
   */
  /**
   * The ref a chip menu was opened on (REQ-LOG-121).
   *
   * The webview holds a display name and a kind, not a `BranchRef`; `BranchPopup.run` reads
   * only the name, so the rest is filled in rather than looked up — a second `for-each-ref`
   * per menu click to recover fields nothing reads would be a round trip for nothing. The
   * `ref` is derived because it is the field that says *which kind* of ref this is, and a
   * caller that later needs it must not have to guess.
   */
  const branchRefFrom = (value: unknown): BranchRef | undefined => {
    if (typeof value !== 'object' || value === null) return undefined;
    const candidate = value as { name?: unknown; ref?: unknown; kind?: unknown };
    if (typeof candidate.name !== 'string' || candidate.name === '') return undefined;
    if (typeof candidate.ref === 'string') return value as BranchRef;
    const kind = candidate.kind;
    if (kind !== 'head' && kind !== 'localBranch' && kind !== 'remoteBranch' && kind !== 'tag') {
      return undefined;
    }
    return {
      name: candidate.name,
      ref: fullRefFor(candidate.name, kind),
      upstream: null,
      hash: '',
      current: false,
      track: '',
    };
  };

  /**
   * A chip row, run against the ref it was opened on (REQ-LOG-121).
   *
   * With no ref the popup opens instead, which is the constraint the requirement states:
   * the commands stay invocable from the palette and the keymap, and absent a ref they ask
   * as they did before.
   */
  /** A ref-chip row runs the popup action `REF_CHIP_ACTIONS` routes its command to (REQ-LOG-121). */
  const chipAction = (page: Asking | undefined, row: unknown, command: string): Promise<void> => {
    const action = REF_CHIP_ACTIONS[command];
    if (!action) throw new Error(`${command} has no branch-popup action in REF_CHIP_ACTIONS`);
    // REQ-BRN-083: a Branches row names its repository too, so the action runs there.
    const ref = asBranchArgument(row);
    const named = branchRefFrom(ref);
    return named ? branches.runAction(named, action, invokedOn(ref), page) : branches.show(undefined, page);
  };

  /**
   * For `registerPageCommand`, an action on a branch, a tag or a repository: a row of the Branches view asks over that view, and a
   * ref in the Log over the Log. Nothing named is the title bar, a key or the palette: only the Branches view can then ask.
   */
  const onRef = <T>(run: (page: Asking | undefined, ref: unknown, selection: unknown) => T) => (page: Asking | undefined, ...args: unknown[]): T => {
    const [ref, selection] = rowArguments(rowPages, args);
    return run(branchListTree.asks(ref) ?? (args.length === 0 ? undefined : page), ref, selection);
  };

  const invokedOn = (value: unknown): Repository | undefined => {
    if (value instanceof vscode.Uri) return manager.locate(value)?.repository;
    const root = repositoryRootOf(value, manager.all.map((repository) => repository.root));
    return root === null ? undefined : manager.all.find((repository) => repository.root === root);
  };

  /**
   * The repositories a branch action was invoked on (REQ-BRN-071, REQ-GIT-034).
   *
   * **Three shapes, because three surfaces invoke these.** A row in the Repositories view is
   * `{ root }` and `invokedOn` already reads it. A row in the *changes* tree is a file, and
   * what it names is its repository. And a
   * multi-selection is an array of either, which is where the fan-out matters: REQ-GIT-034
   * dispatches by content, so a selection spanning two repositories is two repositories and
   * not a question.
   *
   * Deduplicated by root, because ten changed files in one repository are one repository.
   */
  const repositoriesOf = (given?: unknown, chosen?: unknown): Repository[] => {
    const [argument, selection] = fromRow(given, chosen);
    // A folder row carries no entry of its own, so it named no repository and New Branch
    // asked which; its first file's entry names it, as Hide from Changes reads a folder row.
    const candidates = (Array.isArray(selection) && selection.length > 0 ? selection : [argument]).map((candidate: unknown) => {
      const row = candidate as Partial<TreeNode> | null;
      return row?.kind === 'directory' && row.entry === undefined && Array.isArray(row.children)
        ? { entry: filesIn(row as TreeNode)[0]?.entry }
        : candidate;
    });
    const found = new Map<string, Repository>();
    // REQ-EDT-054: a fourth shape, and the one the Explorer sends. `invocationTargets` reads
    // `{root}` and `{entry.repository}`; a `Uri` is neither, so New Branch… on a file would otherwise
    // fall through to "no repositories" and then to whichever came first.
    for (const candidate of candidates) {
      if (candidate instanceof vscode.Uri) {
        const owner = manager.locate(candidate)?.repository;
        if (owner) found.set(owner.root, owner);
      }
    }
    for (const target of invocationTargets(candidates)) {
      const owner = target.kind === 'root'
        ? manager.all.find((repository) => repository.root === target.value)
        : manager.all.find((repository) => repository.workspacePath === target.value);
      if (owner) found.set(owner.root, owner);
    }
    return [...found.values()];
  };
  repositories = manager;
  context.subscriptions.push(manager);

  context.subscriptions.push(
    // With the repository count in the same update, so the Changes view never
    // shows "no repository" between a walk's end and its repositories' arrival.
    manager.onDidChangeScanning((scanning) => void contextKeys.update({
      'gongjubao.scanning': scanning, 'gongjubao.hasRepository': manager.all.length > 0,
    })),
    manager.onDidChange(() => refusedReads.prune()),
    manager.onDidChangeWithheld(() => void contextKeys.update({ 'gongjubao.withheld': manager.withheldNotice() !== null })),
    manager.onDidChange(async (all) => {
      const shallow = all.filter((repository) => repository.state.shallow);
      // REQ-GIT-035: per-repository state is not merged. The context key reports the
      // operation of the repository in scope; the indicator below names which one.
      const busy = all.find((repository) => repository.state.operation !== 'none');
      const conflicted = all.filter((repository) => conflictedEntries(repository.state.status).length > 0);

      await contextKeys.update({
        'gongjubao.hasRepository': all.length > 0,
        'gongjubao.repositoryCount': all.length,
        'gongjubao.repositoryShallow': shallow.length > 0,
        // ponytail: any repository; a file in a remote-less repository of a multi-root
        // workspace still gets the after-click message. Per-file needs a key per editor.
        'gongjubao.hasRemote': all.some((repository) => repository.remotes.length > 0),
        // The Log's branch chips offer the branch on its remote where some remote's host is known.
        'gongjubao.remoteLinkable': all.some((repository) => Object.values(repository.remoteUrls)
          .some((url) => remoteLocation(url, read<Record<string, unknown>>('openOnRemote.hosts', folderScope(repository))) !== null)),
        'gongjubao.operationInProgress': busy?.state.operation ?? 'none',
        'gongjubao.hasConflicts': conflicted.length > 0,
      });

      for (const repository of all) {
        const { operation, status } = repository.state;
        if (operation === 'none') continue;
        // REQ-GIT-013: exactly the actions git will accept, named as the specification names them.
        const descriptor = describeOperation(operation);
        const conflicts = conflictedEntries(status).length;
        const detail = conflicts > 0 ? `${conflicts} conflicted file${conflicts === 1 ? '' : 's'}` : undefined;
        output.warn(
          `${operationSummary(operation, repository.identity.label, detail)} — ` +
            `${descriptor.actions.map((action) => descriptor.labels[action]).join(' · ') || 'no actions available'}`,
        );
      }

      // Republish the file decorations from the same status the tree was built from.
      const byUri = new Map<string, ChangeStatus>();
      for (const repository of all) {
        for (const entry of entriesFor(repository.workspacePath, repository.state.status, manager.resolver, repository.offset)) {
          byUri.set(`${repository.root}/${repositoryPathOf(entry)}`, entry.status);
        }
      }
      decorations.update(byUri);
      // REQ-EDT-031: the ignore actions are offered only where they would do something.
      statusByPath = byUri;
      await publishActiveFile();

      output.info(
        `${all.length} repository/repositories: ` +
          all
            .map((r) => {
              const changes = r.state.status.entries.filter((entry) => entry.unstaged !== 'ignored').length;
              const tracking = r.state.upstream ? ` ↑${r.state.ahead} ↓${r.state.behind}` : '';
              return `${r.identity.label}@${r.state.branch ?? 'detached'}${tracking} ${changes} change(s)`;
            })
            .join(' | '),
      );
    }),
  );

  // REQ-GIT-051: Initialize Repository and Clone, with the object and ref formats.
  context.subscriptions.push(...registerNewRepository(manager, getExecutor));

  // REQ-GIT-005: a shallow clone must offer a way out of being shallow.
  context.subscriptions.push(
    vscode.commands.registerCommand('gongjubao.unshallowRepository', async (clicked?: unknown) => {
      const shallow = manager.all.filter((repository) => repository.state.shallow);
      if (shallow.length === 0) {
        void safeWindow.showInformationMessage(vscode.l10n.t('No shallow repository is open.'));
        return;
      }
      // REQ-GIT-070: from a repository's row, that repository and no question which; matched by
      // root against the shallow ones, so an argument that is not one of them asks as before.
      const row = typeof clicked === 'object' && clicked !== null ? (clicked as { root?: unknown }).root : undefined;
      let target = shallow.find((repository) => repository.root === row);
      // A row that is not a shallow repository (a stale one) asks,
      // as no row does when there is more than one; only no row and one shallow repository need not.
      if (!target && row === undefined && shallow.length === 1) target = shallow[0];
      if (!target) {
        const picked = await vscode.window.showQuickPick(
          shallow.map((repository) => repository.root),
          { title: vscode.l10n.t('Which repository should be unshallowed?') },
        );
        if (!picked) return;
        target = shallow.find((repository) => repository.root === picked);
      }
      if (!target) return;
      // REQ-GIT-070: the whole history is downloaded, which can be large; said before it starts.
      const unshallow = vscode.l10n.t('Unshallow');
      const confirmed = await safeWindow.showWarningMessage(
        vscode.l10n.t('Unshallow {0}? This downloads the repository\'s whole history, which can be large.', target.identity.label),
        { modal: true, detail: vscode.l10n.t('The download can be cancelled from its notification.') },
        unshallow);
      if (confirmed !== unshallow) return;

      await gitProgress(
        { title: vscode.l10n.t('Unshallowing {0}', target.root), cancellable: true },
        async (_progress, token) => {
          const result = await getExecutor().run(['fetch', '--unshallow'], {
            cwd: target.root,
            intent: 'mutate',
            signal: abortOn(token),
          });
          if (failed(result)) {
            // REQ-GIT-025: git's own words and exit code, not a paraphrase.
            void safeWindow.showErrorMessage(vscode.l10n.t('Could not unshallow {0}: {1}.', target.identity.label, gitReason(result)));
          }
        },
      );
      await manager.rescan();
    }),
  );

  // REQ-TW-001: the Git container's Repositories view.
  const repositoriesView = new RepositoriesView(manager);
  // REQ-CMT-103: a repository row's name in the repository's colour.
  context.subscriptions.push(vscode.window.registerFileDecorationProvider(repositoryNames));
  // REQ-GIT-060…062: Scalar from the repository's context menu; never `scalar delete`.
  const scalar = new Scalar(located.path, getExecutor, manager, (scalarExecutor) => gitConsole.follow(scalarExecutor, 'scalar'), reviewPanel);
  repositoriesView.scalarMark = (root) => scalar.mark(root);
  repositoriesView.headerOf = (root) => changesView.headerOf(root);
  const scalarRow = (run: (repository: Repository) => Promise<void>) => async (clicked?: Repository) => {
    const repository = clicked && manager.all.find((each) => each.root === clicked.root);
    if (repository) await run(repository);
  };
  context.subscriptions.push(
    scalar,
    scalar.onDidChange(() => {
      repositoriesView.refresh();
      void contextKeys.update({ 'gongjubao.scalarAvailable': scalar.available });
    }),
    vscode.commands.registerCommand('gongjubao.scalarRegister', scalarRow((repository) => scalar.register(repository))),
    vscode.commands.registerCommand('gongjubao.scalarUnregister', scalarRow((repository) => scalar.unregister(repository))),
    vscode.commands.registerCommand('gongjubao.scalarReconfigure', scalarRow((repository) => scalar.reconfigure(repository))),
    vscode.commands.registerCommand('gongjubao.scalarRun', scalarRow((repository) => scalar.runMaintenance(repository))),
    vscode.commands.registerCommand('gongjubao.scalarClone', () => scalar.clone()),
  );
  void scalar.detect();
  // REQ-ARC-022, REQ-GIT-060: a change of `gongjubao.git.path` or `git.path` looks for
  // git and Scalar again, at once, without a reload. A path that resolves to nothing keeps
  // the git in use and says why, as activation does. The same when the workspace is trusted: the entries of PATH inside
  // it count from then on, and Scalar, refused until then, is asked again.
  const lookAgain = async (why: string): Promise<void> => {
    for (const line of ignoredGitPaths()) output.warn(line);
    const now = resolveGitPath();
    if (!now.found) {
      output.error(`${localise(now.message)} Still using git at ${getExecutor().path}.`);
      void reportResolutionFailure(now.message);
      return void await scalar.detect();
    }
    if (now.path === getExecutor().path) return void await scalar.detect();
    getExecutor().retarget(now.path);
    scalar.gitPath = now.path;
    output.info(`Using git at ${now.path} (from ${now.source}), after ${why}.`);
    await scalar.detect();
    output.info(scalar.found ? `Using scalar at ${scalar.found}.` : 'No scalar beside that git or on PATH; the Scalar entries are hidden.');
    await manager.rescan();
  };
  context.subscriptions.push(
    vscode.workspace.onDidGrantWorkspaceTrust(() => void lookAgain('the workspace was trusted')),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('gongjubao.git.path') || event.affectsConfiguration('git.path')) void lookAgain('a change of the git path setting');
    }),
  );
  // REQ-CMT-100: the number of changes on the activity bar's icon, as Source Control shows its own.
  // A tree view, never shown (`when: false`): VS Code puts a tree view's badge on its container even while the
  // container is closed, which a webview view, resolved only when shown, cannot do.
  const changeCountView = vscode.window.createTreeView('gongjubao.changeCount', { treeDataProvider: { getTreeItem: (item: vscode.TreeItem) => item, getChildren: () => [] } });
  const showChangeCount = (): void => {
    const count = changeCount(manager.all.map((repository) => repository.state.status));
    changeCountView.badge = count === 0 ? undefined
      : { value: count, tooltip: vscode.l10n.t('{0} pending changes', count) };
  };
  showChangeCount();
  context.subscriptions.push(changeCountView, manager.onDidChange(showChangeCount));
  // REQ-LOG-106: one scope, read by every surface that can be narrowed.
  const repositoryScope = new ScopeHolder();
  const repositoriesTree = vscode.window.createTreeView('gongjubao.repositories', {
    treeDataProvider: repositoriesView,
    // REQ-TW-021: the log follows the selection, and the selection may be more than one.
    canSelectMany: true,
  });
  context.subscriptions.push(
    repositoriesView,
    repositoryScope,
    repositoriesTree,
    // REQ-LOG-106: selecting a repository narrows the other surfaces to it; clearing the
    // selection restores the combined view. REQ-TW-004 governs the rest — this is a
    // filter, so nothing here reshapes a tree.
    // REQ-TW-021: *every* selected row, not the first. The view allows more than one, and
    // an empty selection is the combined view — never an empty log, which is
    // indistinguishable from a broken one.
    repositoriesTree.onDidChangeSelection((event) => {
      repositoryScope.set(scopeOf(event.selection.map((row) => row.workspacePath)));
    }),
    repositoryScope.onDidChangeScope(() => changesView.refresh()),
    // REQ-TW-033: a native tree cannot be tinted; its search shows as the tree's message.
    repositoriesView.onDidChangeTreeData(() => { repositoriesTree.message = repositoriesView.message(); }),
  );

  // REQ-CMT-010…015: the changes tree, in the Commit container.
  const changesView = new ChangesView(manager);
  // REQ-CNF-035: the operation header; REQ-RWR-005: a rebase started for Modify or Drop says so.
  // The header is read on refresh; a mark set after git's last change would otherwise wait for the next one.
  const rewriteMarks = new RewriteMarks(context.workspaceState, () => changesView.refresh());
  changesView.headerReader = (repository) => readHeader(manager.git, repository, rewriteMarks);
  // REQ-LOG-106: one scope, read by every surface that can be narrowed.
  changesView.scope = repositoryScope;
  // REQ-CMT-090: the tree drawn as a webview page; `changesView` stays the model.
  // REQ-ARC-045: in a remote session the theme, the grammars (and, the file icon theme) come from
  // the WSL companion when it answers.
  const companion = new CompanionClient(output);
  context.subscriptions.push(companion);
  // REQ-LOG-137: built once now, before the Log or blame asks `%G?`, and on a change of its settings.
  const signatureTrust = new SignatureTrust(context.globalStorageUri.fsPath, getExecutor(), companion, output);
  context.subscriptions.push(signatureTrust);
  const fileIcons = new FileIcons(companion);
  context.subscriptions.push(fileIcons);
  // REQ-SHV-009: the Stashes tab, beside the changes on the one page.
  const stashesView = new StashesView(manager, changesView);
  const changesPage = new ChangesPage(context.extensionUri, changesView, () => ({
    scanning: contextKeys.snapshot['gongjubao.scanning'], hasRepository: manager.all.length > 0,
  }), new KeyLabels(context).label, fileIcons, stashesView);
  /**
   * A command's arguments from a Changes row (REQ-CMT-015, REQ-CMT-090): the page's menu and row actions hand over
   * the row's context, which becomes the row and the rows it acts on, as the tree handed its node and selection.
   */
  const fromRow = (node?: unknown, selected?: unknown): [unknown, unknown] => {
    const id = rowIdOf(node);
    // A row that the Changes tab does not have stays what it is, which names no rows: not "no argument", which is the selection.
    return id === null || !changesPage.owns(id) ? [node, selected] : [changesPage.rowOf(node, true), changesPage.rowsOf(node, undefined, true)];
  };
  /**
   * Runs `act` on the rows that a command is pressed on, after the actions under way (`manager.inOrder`). They are
   * named now, so a selection that changes meanwhile is not taken for them; a row that is gone by then is left out.
   */
  const onRows = <T>(title: string, command: string, node: unknown, selected: unknown, act: (rows: readonly TreeNode[]) => Promise<T>, byPath = false): Promise<T | undefined> => {
    const ids = changesPage.rowsOf(node, selected, byPath).map((row) => row.id);
    return manager.inOrder(title, JSON.stringify([command, node instanceof vscode.Uri ? node.toString() : '', ...ids]), () => act(changesPage.rowsNamed(ids)));
  };
  context.subscriptions.push(
    changesView,
    stashesView,
    repositoryScope.onDidChangeScope(() => void stashesView.refresh()),
    changesPage,
    changesPage.onDidChangeTab((tab) => void contextKeys.update({ 'gongjubao.changesTab': tab })),
    vscode.window.registerWebviewViewProvider(ChangesPage.viewId, changesPage, { webviewOptions: { retainContextWhenHidden: false } }),
    // The empty page's words follow the scan, which they depend on only while no repository is open. Never
    // with one: a rescan after Stage would rebuild the boxes from the index not yet reread and drop the ticked
    // state, the ✓ coming back for a moment before the row moves (E2E-CMT-012's in-page trace).
    manager.onDidChangeScanning(() => { if (manager.all.length === 0) changesView.refresh(); }),
  );
  // REQ-CMT-082: Hide from Changes, the hidden count as the view's description, and the
  // Hidden Changes pick in its title bar while anything is hidden.
  const hiddenChanges = new HiddenChanges(manager);
  // REQ-CMT-110: the marks of Always Take Incoming, and where a copy of a local version is named.
  const incomingMarks = new IncomingMarks(manager);
  incomingCopies.log = (line) => output.warn(line);
  /** The repository paths of the clicked or selected file and folder rows, a folder's ending in `/`, by repository. */
  const pathsOfRows = (node?: unknown, selected?: unknown) => {
    const rows = changesPage.rowsOf(node, selected, true).filter((row) => row.kind === 'file' || row.kind === 'directory');
    const byRepository = new Map<string, { repository: Repository; paths: string[] }>();
    for (const row of rows) {
      const entry = row.entry ?? filesIn(row)[0]?.entry;
      const repository = entry && manager.all.find((each) => each.workspacePath === entry.repository);
      if (!entry || !repository) continue;
      // REQ-CMT-106: with a filter on, a folder row is the files it shows; the folder's own line would also take
      // the files that the filter does not show.
      const paths = row.kind === 'file' ? [repositoryPathOf(entry)]
        : changesView.narrowed ? filesIn(row).flatMap((file) => (file.entry ? [repositoryPathOf(file.entry)] : []))
        : [`${repositoryPathOf({ ...entry, path: row.path })}/`];
      const group = byRepository.get(repository.root) ?? { repository, paths: [] };
      group.paths.push(...paths);
      byRepository.set(repository.root, group);
    }
    return [...byRepository.values()];
  };
  const showHidden = () => {
    changesPage.setDescription(changesView.hiddenCount > 0 ? localise(hiddenDescription(changesView.hiddenCount)) : '');
    void contextKeys.update({ 'gongjubao.hasHiddenChanges': manager.all.some((repository) => hiddenOf(repository).length > 0), 'gongjubao.changesFiltered': changesView.narrowed });
  };
  showHidden();
  context.subscriptions.push(
    hiddenChanges,
    hiddenChanges.onDidChange(() => changesView.refresh()),
    changesView.onDidChangeTreeData(showHidden),
    vscode.commands.registerCommand('gongjubao.hideFromChanges', (node?: unknown, selected?: unknown) => {
      for (const group of pathsOfRows(node, selected)) hiddenChanges.hide(group.repository, group.paths);
    }),
    // REQ-CMT-110: Always Take Incoming, its counterpart on a marked row, and a pattern.
    incomingMarks,
    incomingMarks.onDidChange(() => changesView.refresh()),
    vscode.commands.registerCommand('gongjubao.takeIncoming', (node?: unknown, selected?: unknown) => {
      for (const group of pathsOfRows(node, selected)) incomingMarks.mark(group.repository, group.paths);
    }),
    vscode.commands.registerCommand('gongjubao.stopTakingIncoming', (node?: unknown, selected?: unknown) => {
      for (const group of pathsOfRows(node, selected)) incomingMarks.unmark(group.repository, group.paths);
    }),
    vscode.commands.registerCommand('gongjubao.takeIncomingPattern', async (node?: unknown) => {
      const [group] = node === undefined ? [] : pathsOfRows(node);
      const repository = await resolveRepository(manager, group?.repository);
      if (repository) await incomingMarks.markPattern(repository, suggestedPattern(group?.paths[0] ?? ''));
    }),
    vscode.commands.registerCommand('gongjubao.hiddenChanges', () => hiddenChanges.show()),
    // REQ-CMT-106: the file filter of the Changes view.
    vscode.commands.registerCommand('gongjubao.filterChanges', async () => {
      await vscode.commands.executeCommand('gongjubao.changes.focus');
      changesPage.openFilter();
    }),
    vscode.commands.registerCommand('gongjubao.clearChangesFilter', () => changesPage.clearFilter()),
    // REQ-GIT-086: what `git status` in a terminal does, because it is that: one `git status`
    // per repository with optional locks allowed (intent `mutate`, so GIT_OPTIONAL_LOCKS is not set), which
    // writes the refreshed stat data back to the index. Our own status is a read and never does, so on a
    // tree whose stat data went stale every status re-reads those files (measured: 4 s on 40 000 files,
    // 30 ms after one `git status`). git takes `index.lock` only to write at the end (28 ms of 237 on
    // 40 000 files; `update-index --refresh` held it for the whole run) and, when another holds it, writes
    // nothing and still exits 0, so a terminal `git add` is not refused for the run. `status` is never
    // reviewed (NOT_REVIEWED), so review mode opens no page; untrusted, it is refused at the executor and
    // the rescan alone runs. One repository's failure does not stop the others or the rescan. Submodules
    // are left to their own run (REFRESH_STATUS_ARGS).
    vscode.commands.registerCommand('gongjubao.refreshChanges', () => viewProgress(STATE_VIEWS, (async () => {
      await Promise.allSettled(manager.all.map((repository) => getExecutor().run([...REFRESH_STATUS_ARGS], { cwd: repository.root, intent: 'mutate' })));
      await manager.rescan({ quiet: true });
    })())),
    // REQ-CMT-081: an unversioned file's Delete…, asked first as the Explorer's Delete is,
    // and to the trash; a folder or section row deletes the unversioned files under it.
    vscode.commands.registerCommand('gongjubao.deleteUntracked', (node?: unknown, selected?: unknown) => onRows(vscode.l10n.t('Delete'), 'deleteUntracked', node, selected, async (rows) => {
      if (refuseWhenUntrusted('Delete')) return;
      const targets = [...new Map(rows.flatMap(filesIn).flatMap((row) => row.entry?.status === 'unversioned'
        ? [[row.entry.path, { entry: row.entry, uri: changesView.uriFor(row.entry) }] as const] : [])).values()];
      const uris = targets.map(({ uri }) => uri);
      if (uris.length === 0) return;
      const git = getExecutor();
      for (const each of new Set(targets.map(({ entry }) => entry.repository))) {
        const root = manager.absoluteRoot(each);
        if (root !== undefined && refuseWhenUntrusted('Delete', undefined, { git, root })) return;
      }
      const name = (uri: vscode.Uri) => uri.path.split('/').at(-1) ?? uri.path;
      const trash = vscode.l10n.t('Move to Trash');
      const restore = uris.length === 1 ? vscode.l10n.t('You can restore it from the Trash.') : vscode.l10n.t('You can restore them from the Trash.');
      /** `onDisk`, to compare; null when the file is gone. */
      const stateOf = (uri: vscode.Uri) => {
        const found = onDisk(uri.fsPath);
        return found && JSON.stringify(found);
      };
      const before = uris.map(stateOf);
      const picked = await askEither(changesPage, {
        repository: null,
        message: uris.length === 1
          ? vscode.l10n.t('Are you sure you want to delete \'{0}\'?', name(uris[0] as vscode.Uri))
          : vscode.l10n.t('Are you sure you want to delete the following {0} files?', uris.length),
        // A long name is cut in the title, and whole in the list.
        ...(uris.length === 1 && namedPath(name(uris[0]!)) !== name(uris[0]!)
          ? { page: { title: vscode.l10n.t('Are you sure you want to delete \'{0}\'?', namedPath(name(uris[0]!))), text: restore, list: uris.map(name) } } : {}),
        list: uris.length === 1 ? [] : uris.map(name), detail: restore, buttons: [trash],
      });
      if (picked !== trash) return;
      // Staged while the question was open, it is not an unversioned file any more; edited, it is not the one asked about.
      const still = await changesView.stillUntracked(targets.map(({ entry }) => entry)).catch(() => null);
      if (still === null || targets.some(({ entry, uri }, at) => {
        const now = stateOf(uri);
        return now !== null && (!still.has(entry) || now !== before[at]);
      })) {
        changedMeanwhile(vscode.l10n.t('Delete'));
        return;
      }
      const said = (error: unknown) => withoutPeriod(error instanceof Error ? error.message : String(error));
      // The rows go while the files are deleted; those of a file that was refused come back before the next question.
      const gone = (from: readonly { entry: (typeof targets)[number]['entry'] }[]) => {
        const ends = [...new Set(from.map(({ entry }) => entry.repository))].flatMap((repository) => {
          const root = manager.absoluteRoot(repository);
          return root === undefined ? [] : [manager.expected.show(root, { kind: 'remove', paths: from.filter(({ entry }) => entry.repository === repository).map(({ entry }) => repositoryPathOf(entry)) })];
        });
        return () => { for (const end of ends) end(); };
      };
      let shown = gone(targets);
      // `changesView.refresh()` only draws the state last read. git's status is read again here, since the delete
      // itself tells git nothing and a remote window can miss the watcher's event.
      const roots = new Set(targets.flatMap(({ entry }) => manager.absoluteRoot(entry.repository) ?? []));
      const readAgain = () => mapWithConcurrency([...roots], (root) => manager.refresh(root));
      const refused: { entry: (typeof targets)[number]['entry']; uri: vscode.Uri; error: unknown; file: string }[] = [];
      try {
        for (const { entry, uri } of targets) {
          try {
            await vscode.workspace.fs.delete(uri, { useTrash: true });
          } catch (error) {
            // A file already gone is not asked about.
            const file = stateOf(uri);
            if (file !== null) refused.push({ entry, uri, error, file });
          }
        }
        // A file system with no trash (a WSL or SSH window's) refuses every one, with no code of its own
        // (`FileSystemError` `Unknown`, measured). As the Explorer does after a failed move to the trash: asked once,
        // modal, and deleted without the trash only on Delete Permanently. Declined, every file stays.
        if (refused.length > 0) {
          await readAgain();
          shown();
          const permanently = vscode.l10n.t('Delete Permanently');
          const reasons = [...new Set(refused.map(({ error }) => `${said(error)}.`))].join('\n');
          const cannot = vscode.l10n.t('This cannot be undone.');
          const answer = await askEither(changesPage, {
            repository: null,
            page: refused.length === 1
              ? { title: vscode.l10n.t('Delete it permanently?'), text: [vscode.l10n.t('Unable to move \'{0}\' to the trash.', name(refused[0]!.uri)), reasons, cannot].join('\n\n') }
              : { title: vscode.l10n.t('Delete them permanently?'), text: [vscode.l10n.t('Unable to move {0} files to the trash.', refused.length), reasons, cannot].join('\n\n'), list: refused.map(({ uri }) => name(uri)) },
            message: refused.length === 1
              ? vscode.l10n.t('Unable to move \'{0}\' to the trash. Delete it permanently?', name(refused[0]!.uri))
              : vscode.l10n.t('Unable to move {0} files to the trash. Delete them permanently?', refused.length),
            list: refused.length === 1 ? [] : refused.map(({ uri }) => name(uri)),
            detail: `${reasons}\n\n${cannot}`, buttons: [permanently],
          });
          if (answer === permanently) {
            // What changed while the question was open is not deleted for good. Read again
            // after the answer: still untracked (one `git status` per repository), and the same file, not edited.
            let untracked: Set<unknown>;
            try {
              untracked = await changesView.stillUntracked(refused.map(({ entry }) => entry));
            } catch (error) {
              void safeWindow.showErrorMessage(vscode.l10n.t('Nothing was deleted: could not read the files\' state again: {0}.', said(error)));
              untracked = new Set();
              refused.length = 0;
            }
            shown = gone(refused.filter(({ entry }) => untracked.has(entry)));
            const kept: string[] = [];
            const edited: string[] = [];
            for (const { entry, uri, file } of refused) {
              const now = stateOf(uri);
              if (now === null) continue;
              if (!untracked.has(entry)) {
                kept.push(name(uri));
                continue;
              }
              if (now !== file || onDisk(uri.fsPath) === 'folder') {
                edited.push(name(uri));
                continue;
              }
              try {
                await vscode.workspace.fs.delete(uri, { useTrash: false });
              } catch (error) {
                void safeWindow.showErrorMessage(vscode.l10n.t('Could not delete {0}: {1}.', name(uri), said(error)));
              }
            }
            if (kept.length > 0) void safeWindow.showInformationMessage(vscode.l10n.t('Not deleted, no longer untracked: {0}.', kept.join(', ')));
            if (edited.length > 0) void safeWindow.showInformationMessage(vscode.l10n.t('Not deleted, changed while the question was open: {0}.', edited.join(', ')));
          }
        }
        await readAgain();
      } finally {
        shown();
      }
    })),
  );
  const setChangesLayout = (layout: 'sections' | 'repositories') => {
    const settings = vscode.workspace.getConfiguration('gongjubao.changes');
    const inWorkspace = settings.inspect('layout')?.workspaceValue !== undefined;
    // The workspace's value hides the user's: written there, the click would do nothing.
    if (inWorkspace && refuseWhenUntrusted('Changing a workspace setting')) return undefined;
    return settings.update('layout', layout, inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
  };
  const toggleIgnored = () => contextKeys.update({ 'gongjubao.changesShowIgnored': changesView.toggleIgnored() });
  const toggleFlatten = () => contextKeys.update({ 'gongjubao.changesFlat': changesView.toggleFlatten() });
  context.subscriptions.push(
    // A toggle is two commands, one title per state, shown by `when` on the key it publishes
    // (VS Code does not read `toggled` from an extension's manifest, measured on 1.138 and 1.144).
    vscode.commands.registerCommand('gongjubao.toggleIgnoredFiles', toggleIgnored),
    vscode.commands.registerCommand('gongjubao.hideIgnoredFiles', toggleIgnored),
    vscode.commands.registerCommand('gongjubao.toggleFlattenTree', toggleFlatten),
    vscode.commands.registerCommand('gongjubao.viewAsTree', toggleFlatten),
    // REQ-CMT-101: the layout, in the workspace settings when they hold it, else in the user settings.
    vscode.commands.registerCommand('gongjubao.showRepositoriesFirst', () => setChangesLayout('repositories')),
    vscode.commands.registerCommand('gongjubao.showSectionsFirst', () => setChangesLayout('sections')),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('gongjubao.changes.layout')) changesView.refresh();
    }),
  );

  // REQ-CMT-021: staging and unstaging act on the whole selection (REQ-CMT-015).
  /**
   * The rows a changes-tree command acts on (REQ-CMT-015): what VS Code hands it — the clicked
   * row and **every selected row**, as `(clicked, selected)` — then the tree's own selection
   * (a keybinding passes nothing), then the one row. The second argument was ignored, so the
   * selection came only from the view, which a caller other than its own menu cannot set.
   */
  const rowsOf = (node?: unknown, selected?: unknown, byPath = false): readonly TreeNode[] => changesPage.rowsOf(node, selected, byPath);
  const selectedPaths = (node?: unknown, selected?: unknown, byPath = false): string[] =>
    [...new Set(rowsOf(node, selected, byPath).flatMap((item) => filesIn(item).map((file) => file.path)))];

  context.subscriptions.push(
    // REQ-CMT-096: + and − took the box's place, so they draw the rows as asked and run the view's
    // progress bar while git works, as the box did (`asAsked`).
    vscode.commands.registerCommand('gongjubao.stage', (node?: unknown, selected?: unknown) => {
      // From the Explorer's Git menu: files and folders, not rows of this view.
      if (node instanceof vscode.Uri) return changesView.stageUris(resourcesOf(node, selected));
      // REQ-CMT-099: under a Staged row only what is partly staged has a rest to stage; `git add` on a staged
      // deletion fails (`pathspec did not match`), and on a fully staged file does nothing.
      const paths = [...new Set(rowsOf(node, selected, true).flatMap(filesIn)
        .filter((file) => file.section !== 'staged' || isPartlyStaged(file)).map((file) => file.path))];
      return changesView.asAsked(rowsOf(node, selected, true).map((row) => [row, true] as const), { stage: paths }, changesPage);
    }),
    // A staged rename is unstaged with its old path, or that stays staged as deleted.
    vscode.commands.registerCommand('gongjubao.unstage', (node?: unknown, selected?: unknown) => {
      const rows = rowsOf(node, selected, true);
      const paths = [...new Set([...selectedPaths(node, selected, true), ...rows.flatMap((item) => filesIn(item))
        .flatMap((file) => (file.entry?.side === 'staged' && file.entry.status === 'renamed' && file.entry.originalPath ? [file.entry.originalPath] : []))])];
      return changesView.asAsked(rows.map((row) => [row, false] as const), { unstage: paths });
    }),
    vscode.commands.registerCommand('gongjubao.stageAll', () => changesView.stageAll(false, changesPage)),
    vscode.commands.registerCommand('gongjubao.stageAllTracked', () => changesView.stageAll(true, changesPage)),
  );

  // REQ-DIF-001…005: virtual documents and the native diff editor.
  const diffs = new DiffProvider(manager);
  // REQ-DIF-058: read from the active theme's own file; the tokeniser consumes it.
  const tokenTheme = new ActiveThemeService(output, companion);
  // The installed grammars, and the tokeniser that colours a range with them.
  const grammars = new GrammarRegistry(context.extensionPath, output, companion);
  const tokens = new TokenService(tokenTheme, grammars);
  context.subscriptions.push(tokenTheme, grammars, tokens);
  // REQ-DIF-070: every two-version comparison opens side-by-side unless `diff.viewer` is native.
  // Its columns are coloured by the tokeniser above.
  const sideBySide = new SideBySideDiff(context, manager, diffs, tokens, output);
  diffs.sideBySide = sideBySide;
  // REQ-DIF-127: the changes of all files as one list, in the order and under the filter of the Changes view.
  sideBySide.list = () => filesToWalk(changesView.getChildren().flatMap(filesIn));
  // The row of the file a step shows is selected; the focus stays in the comparison, and no other diff opens.
  sideBySide.onWalk = (root, path) => {
    const repository = manager.atRoot(root)?.workspacePath;
    const row = changesView.getChildren().flatMap(filesIn)
      .find((each) => each.entry !== undefined && each.entry.repository === repository && each.section !== 'compared' && repositoryPathOf(each.entry) === path);
    if (row) void changesPage.reveal(row, { select: true });
  };
  // REQ-BRN-021: a file in the way opens its diff, the target against your copy.
  localChangeDiffs.open = (root, path, against) =>
    diffs.openDiff({ repositoryRoot: root, path, left: { kind: 'commit', rev: against }, right: WORKING });
  // REQ-SYN-044: your version against the one taken; alone when the incoming side deleted the file.
  incomingCopies.open = async (root, path, rev) => {
    if (existsSync(join(root, path))) return localChangeDiffs.open?.(root, path, rev);
    await vscode.commands.executeCommand('vscode.open', DiffProvider.uriFor({ repositoryRoot: root, path, revision: { kind: 'commit', rev } }));
  };
  reviewPanel.openFileDiff = (root, path, change) =>
    diffs.openDiff({ repositoryRoot: root, path, ...fileDiffSides(change), viewColumn: vscode.ViewColumn.Beside });
  context.subscriptions.push(
    sideBySide,
    // REQ-DIF-090: and every diff anything else in VS Code opens.
    new Everywhere(sideBySide, diffs.ownNative, (file) => vscode.commands.executeCommand('gongjubao.openMergeEditor', file)),
    diffs,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, diffs),
  );

  /**
   * Resolve a tree node to the repository and repository-relative path git needs.
   *
   * An editor or Explorer menu hands over the resource itself rather than a tree node
   * (REQ-EDT-040), so a Uri is answered from the path resolver. Only a call carrying
   * nothing at all falls back to the tree's selection.
   */
  const locate = (node?: unknown): { root: string; path: string } | undefined => {
    if (node instanceof vscode.Uri) return manager.locate(node);
    const entry = changesPage.rowOf(node)?.entry;
    if (!entry) return undefined;
    const root = manager.absoluteRoot(entry.repository);
    if (!root) return undefined;
    return { root, path: repositoryPathOf(entry) };
  };

  const SIDES: Record<'head' | 'staged' | 'local', Revision> = {
    head: HEAD,
    staged: INDEX,
    local: WORKING,
  };

  // REQ-CMT-022: the six comparisons around the index.
  const compare = async (id: ComparisonId, node?: TreeNode): Promise<void> => {
    const target = locate(node);
    if (!target) return;

    const sides = COMPARISON_SIDES[id];
    if (sides === 'three') {
      // A conflicted file has no stage 0, so HEAD | Staged | Local shows the
      // markers in a garbled third column. It opens the merge resolver instead, from every caller.
      const unmerged = await manager.git.text(['ls-files', '--unmerged', '--', target.path], { cwd: target.root });
      if (unmerged.trim() !== '') {
        await vscode.commands.executeCommand('gongjubao.openMergeEditor', vscode.Uri.joinPath(vscode.Uri.file(target.root), target.path));
        return;
      }
      // REQ-DIF-030 and section 8.5: one tab, three aligned columns — or the external diff
      // tool when `diff.threeWayViewer` asks for it and one is configured (REQ-DIF-060). It opened
      // two native diffs before: VS Code's three-way merge editor is proposed API reached by
      // an underscore-prefixed command, which REQ-ARC-011 and REQ-ARC-012 rule out.
      if (read<string>('diff.threeWayViewer') === 'external' && await externalTools.threeWay(target.root, target.path)) return;
      await threeWay.show(target.path, { ours: 'HEAD', base: ':0', theirs: null },
        { ours: 'HEAD', base: 'Staged', theirs: 'Local' }, { root: target.root });
      return;
    }

    const [left, right] = sides;
    if (left === right) {
      /**
       * REQ-DIF-044: **Show Staged Version** and **Show Local Version** get the same guard
       * `openDiff` has.
       *
       * This is the path `openDiff`'s try/catch does
       * not cover, because it opens one document rather than a comparison. A version that
       * cannot be shown says which version and why.
       */
      try {
        await vscode.window.showTextDocument(
          diffs.side(target.root, target.path, SIDES[left]), { preview: true });
      } catch (error) {
        void safeWindow.showErrorMessage(vscode.l10n.t(
          'Could not show the {0} version of {1}: {2}.', left, target.path, withoutPeriod(reasonFor(error))));
      }
      return;
    }
    await diffs.openDiff({
      repositoryRoot: target.root, path: target.path, left: SIDES[left], right: SIDES[right],
    });
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('gongjubao.compareThreeVersions', (n?: TreeNode) => compare('threeVersions', n)),
    vscode.commands.registerCommand('gongjubao.showStagedVersion', (n?: TreeNode) => compare('showStaged', n)),
    vscode.commands.registerCommand('gongjubao.showLocalVersion', (n?: TreeNode) => compare('showLocal', n)),
    vscode.commands.registerCommand('gongjubao.compareWithStaged', (n?: TreeNode) => compare('localVsStaged', n)),
    vscode.commands.registerCommand('gongjubao.compareStagedWithHead', (n?: TreeNode) => compare('stagedVsHead', n)),
    vscode.commands.registerCommand('gongjubao.compareStagedWithLocal', (n?: TreeNode) => compare('stagedVsLocal', n)),
  );

  // REQ-CMT-040…047: the commit message, as a real TextDocument.
  // REQ-DIF-102: the diff and merge pages' find history, per workspace.
  keepFindHistoryIn(context.workspaceState);
  const message = new CommitMessageEditor(manager, context.workspaceState, output);
  message.onState = () => void contextKeys.update({
    'gongjubao.messageSignedOff': message.signedOff,
    'gongjubao.messageAmending': message.amendState.enabled,
    'gongjubao.messageModifying': message.modifyingState,
  });
  // REQ-CMT-048: the message written by a chat model, its choice kept for every workspace.
  const generator = new CommitMessageGenerator(manager, context.globalState);
  generator.log = (line, failed) => (failed ? output.warn(line) : output.info(line));
  generator.showLog = () => output.show(true);
  const messageView = new MessageView(context.extensionUri, message, generator, () => {
    const first = manager.all[0];
    const branch = first?.state.branch ?? null;
    return first && branch !== null && isProtected(branch, protectedBranchPatterns(folderScope(first))) ? branch : null;
  }, manager.onDidChange);
  context.subscriptions.push(
    message,
    vscode.commands.registerCommand('gongjubao.openCommitMessage', () => message.open()),
    // REQ-CMT-084: the message view, between Changes and History.
    messageView,
    vscode.window.registerWebviewViewProvider(MessageView.viewId, messageView, { webviewOptions: { retainContextWhenHidden: false } }),
    vscode.commands.registerCommand('gongjubao.insertMessageFromHistory', () => message.insertFromHistory()),
    vscode.commands.registerCommand('gongjubao.generateCommitMessage', () => messageView.generate()),
    vscode.commands.registerCommand('gongjubao.selectCommitMessageModel', async () => {
      await generator.model(true);
      await messageView.readModels();
    }),
    vscode.commands.registerCommand('gongjubao.toggleSignOff', () => message.toggleSignOff()),
    vscode.commands.registerCommand('gongjubao.removeSignOff', () => message.toggleSignOff()),
    vscode.commands.registerCommand('gongjubao.toggleAmend', () => message.toggleAmend()),
    vscode.commands.registerCommand('gongjubao.stopAmending', () => message.toggleAmend()),
    vscode.commands.registerCommand('gongjubao.showSigningStatus', async () => {
      const status = await message.signingStatus();
      const repository = manager.all[0];
      if (!status || !repository) return;

      // REQ-CMT-047 asks for a link to the relevant setting. These are git's settings,
      // not VS Code's (REQ-SET-012), so the link opens the repository's git config —
      // opening a VS Code settings page would point at something that does not exist.
      // The setting name is git's own vocabulary and is not translated (REQ-A11Y-022);
      // the sentence around it is.
      const open = vscode.l10n.t('Open .git/config ({0})', status.setting);
      const choice = await safeWindow.showInformationMessage(localise(status.message), open);
      if (choice !== open) return;

      const config = vscode.Uri.file(`${repository.gitDir}/config`);
      const document = await vscode.workspace.openTextDocument(config);
      const editor = await vscode.window.showTextDocument(document);
      const line = document.getText().split('\n')
        .findIndex((text) => text.includes(status.setting.split('.').at(-1) ?? ''));
      if (line >= 0) {
        editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenter);
        editor.selection = new vscode.Selection(line, 0, line, 0);
      }
    }),
  );

  // REQ-EDT-001, REQ-EDT-005: gutter markers, drawn by the platform from the index.
  const quickDiff = new QuickDiff(manager);
  context.subscriptions.push(quickDiff);

  // REQ-EDT-002, REQ-EDT-003, REQ-EDT-004: acting on one change.
  const changes = new ChangeActions(manager, diffs);

  /**
   * REQ-EDT-007: the same command, from the inline widget or from the editor.
   *
   * VS Code invokes a `scm/change/title` command with `(uri, changes, index)` — verified
   * against the shipped built-in Git extension, whose handler has exactly that shape. The
   * editor invokes it with nothing. One command id serves both, so the palette, the menus
   * and the keybindings all name the same action rather than three spellings of it.
   */
  /**
   * The hunk a diff-gutter button was clicked on (REQ-ARC-014).
   *
   * Every field is checked rather than cast: this arrives from a proposed API, and the shape
   * is one the extension does not control. An object that is not this shape returns
   * `undefined` and the caller falls through to the routes it had before.
   */
  const gutterInvocation = (
    value: unknown,
  ): { uri: vscode.Uri; ranges: LineRange[]; wholeHunks: boolean; shown?: string } | undefined => {
    if (typeof value !== 'object' || value === null) return undefined;
    const candidate = value as { modifiedUri?: unknown; mapping?: unknown; originalUri?: unknown };
    if (!(candidate.modifiedUri instanceof vscode.Uri)) return undefined;
    const modified = (candidate.mapping as { modified?: unknown } | undefined)?.modified;
    if (typeof modified !== 'object' || modified === null) return undefined;
    const { startLineNumber, endLineNumberExclusive } = modified as {
      startLineNumber?: unknown; endLineNumberExclusive?: unknown;
    };
    if (typeof startLineNumber !== 'number' || typeof endLineNumberExclusive !== 'number') {
      return undefined;
    }
    // `endLineNumberExclusive` is one past the last line, and an *empty* range — a pure
    // deletion, which occupies no modified line — collapses to the line it sits before.
    // The index's text as the gutter shows it (the original side when staging, the
    // modified side when unstaging from a HEAD-to-index diff), so a stale view is refused.
    const isIndex = (side: unknown): side is vscode.Uri =>
      side instanceof vscode.Uri && side.scheme === SCHEME && decodeQuery(side.path, side.query).revision.kind === 'index';
    const indexSide = [candidate.originalUri, candidate.modifiedUri].find(isIndex);
    const shown = indexSide === undefined ? undefined
      : vscode.workspace.textDocuments.find((document) => document.uri.toString() === indexSide.toString())?.getText();
    return {
      uri: candidate.modifiedUri,
      ranges: [{ start: startLineNumber, end: Math.max(startLineNumber, endLineNumberExclusive - 1) }],
      wholeHunks: true,
      ...(shown !== undefined ? { shown } : {}),
    };
  };

  const changeTarget = (
    uri?: unknown,
    lineChanges?: unknown,
    index?: unknown,
  ): { uri: vscode.Uri; ranges: LineRange[]; wholeHunks: boolean; shown?: string } | undefined => {
    // REQ-ARC-014: the proposed variant's diff-gutter toolbar invokes with
    // `(originalUri, modifiedUri)` — read out of the 1.136.1 bundle, which builds the hunk
    // toolbar's actions with `g.model.original.uri, g.model.modified.uri`. Neither is a
    // `LineChange[]`, so without this the call fell through to the active editor and staged
    // whatever that happened to be. The modified side is the file being changed.
    // REQ-ARC-014: the diff gutter's toolbar forwards one object rather than positional
    // arguments — `{ mapping, originalWithModifiedChanges, originalUri, modifiedUri }`, from
    // the action runner in the 1.136.1 bundle.
    //
    // **`mapping` is the point.** It is the hunk the button belongs to, as a line-range
    // mapping whose `modified` side carries `startLineNumber` and `endLineNumberExclusive`.
    // Not the *active editor's selection*: that reports "The selection covers no change" on
    // every click, because a diff opens with the caret at line 1 and the hunk is somewhere else. A gutter button already knows what it points
    // at; asking the cursor was asking the wrong thing.
    const gutter = gutterInvocation(uri);
    if (gutter) return gutter;

    const range = rangeFromInvocation(lineChanges, index);
    // The widget names the exact lines of the change it is on, so exactly those lines are
    // staged. Git's own hunks are coarser — three edits six lines apart in a fifteen-line
    // file are one hunk, because their context overlaps — and taking the whole hunk there
    // would stage two changes the user did not point at.
    if (range && uri instanceof vscode.Uri) return { uri, ranges: [range], wholeHunks: false };

    const editor = vscode.window.activeTextEditor;
    if (!editor) return undefined;
    // A caret names a position, not an extent, so from the editor the unit is the hunk
    // the caret sits in — which is what "Stage This Change" means with no selection.
    return {
      uri: editor.document.uri,
      ranges: editor.selections.map((selection) => ({
        start: selection.start.line + 1,
        end: selection.end.line + 1,
      })),
      wholeHunks: true,
    };
  };

  context.subscriptions.push(
    vscode.commands.registerTextEditorCommand('gongjubao.nextChange', (editor) => changes.goToChange(editor, 'next')),
    vscode.commands.registerTextEditorCommand('gongjubao.previousChange', (editor) => changes.goToChange(editor, 'previous')),
    vscode.commands.registerCommand('gongjubao.rollbackChange', (uri?: unknown, lineChanges?: unknown, index?: unknown) => {
      const target = changeTarget(uri, lineChanges, index);
      return target ? changes.rollbackRanges(target.uri, target.ranges) : Promise.resolve();
    }),
    vscode.commands.registerTextEditorCommand('gongjubao.showDiffForChange', (editor) => changes.showDiffForChange(editor)),
    vscode.commands.registerTextEditorCommand('gongjubao.copyPreviousContent', (editor) => changes.copyPreviousContent(editor)),
  );

  // REQ-CMT-050…058, REQ-CMT-060…061: committing, its guards, and rollback.
  const runner = new CommitRunner(manager, message, gitConsole);
  let commitWaits: string | null = null;
  /** A stage still under way is in this commit: its rows already show it. One commit waits at a time, as a second one would find its files committed. */
  const commitInOrder = async (title: string, act: () => Promise<unknown>): Promise<unknown> => {
    if (commitWaits !== null) {
      if (commitWaits !== title) void safeWindow.showInformationMessage(vscode.l10n.t('{0} was not started: {1} already waits for the change before it to finish.', title, commitWaits));
      return;
    }
    commitWaits = title;
    let waits = true;
    const waited = () => {
      if (waits) commitWaits = null;
      waits = false;
    };
    try {
      return await manager.inOrder(title, 'commit', () => {
        waited();
        return act();
      });
    } finally {
      waited();
    }
  };
  context.subscriptions.push(
    // REQ-RWR-005: while a Modify Commit waits, Commit is its Amend.
    vscode.commands.registerCommand('gongjubao.commit', () => commitInOrder(vscode.l10n.t('Commit'), async () => {
      if (!(await rewrite.amendModify(undefined, changesPage))) await runner.commit({ push: false, page: changesPage });
    })),
    vscode.commands.registerCommand('gongjubao.commitAndPush', () => commitInOrder(vscode.l10n.t('Commit and Push'), () => runner.commit({ push: true, page: changesPage }))),
    vscode.commands.registerCommand('gongjubao.commitEmpty', () => commitInOrder(vscode.l10n.t('Commit Empty'), () => runner.commit({ push: false, allowEmpty: true, page: changesPage }))),
    vscode.commands.registerCommand('gongjubao.commitNoVerify', () => commitInOrder(vscode.l10n.t('Commit without Running Hooks'), () => runner.commit({ push: false, noVerify: true, page: changesPage }))),
    // The question names files and sections, so it waits for the ones git has.
    vscode.commands.registerCommand('gongjubao.rollback', (node?: unknown, selected?: unknown) => onRows(vscode.l10n.t('Rollback'), 'rollback', node, selected, async (rows) => {
      // REQ-EDT-040: from the editor's Git submenu the subject is the open file, which
      // arrives as a Uri and has no tree node to read a status from.
      if (node instanceof vscode.Uri) {
        const target = manager.locate(node);
        const status = statusByPath.get(node.fsPath);
        if (target && status) return rollbackFile({ repository: target.repository, path: target.path, status }, runner);
        // A folder, or a submodule, which git lists in its host.
        const changed = status !== undefined || [...statusByPath].some(([path, each]) => each !== 'ignored' && path.startsWith(node.fsPath + sep));
        if (!changed) return rollbackFile(undefined, runner);
        void safeWindow.showInformationMessage(vscode.l10n.t('Rollback was not started: select the changes of the folder {0} in the Changes view. Nothing was changed.', basename(node.fsPath)));
        return Promise.resolve();
      }
      return rollbackRows(rows, manager, changesPage, runner);
    })),
  );

  // REQ-CMT-030…032: stage part of a file from the editor's own selection.
  const partial = new PartialStaging(manager);
  /** What the view showed: the gutter's index text, and a lens's index blob, each checked. */
  const seenOf = (shown: string | undefined, built: unknown): Seen => {
    const blob = (built as { indexBlob?: unknown } | undefined)?.indexBlob;
    return {
      ...(shown !== undefined ? { text: shown } : {}),
      ...(typeof blob === 'string' && /^[0-9a-f]{40,64}$/.test(blob) ? { indexBlob: blob } : {}),
    };
  };
  // REQ-DIF-047, REQ-DIF-049: the same two commands, reached from inside the diff.
  const diffLenses = new DiffLenses(manager);
  context.subscriptions.push(
    diffLenses,
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, diffLenses),
    vscode.commands.registerTextEditorCommand('gongjubao.stageSelectedRanges', (editor) =>
      partial.stageSelection(editor, false),
    ),
    // REQ-EDT-002, REQ-EDT-007: Stage This Change — the hunk the widget is on, or the
    // one under the caret, and nothing else.
    // REQ-CMT-031 in reverse: what the per-line checkbox does when it is already ticked.
    // A lens adds a fourth argument, `{ indexBlob }`, the index blob it was built from.
    vscode.commands.registerCommand('gongjubao.unstageChange', (uri?: unknown, lineChanges?: unknown, index?: unknown, built?: unknown) => {
      const target = changeTarget(uri, lineChanges, index);
      return target ? partial.unstageRanges(target.uri, target.ranges, target.wholeHunks, seenOf(target.shown, built)) : Promise.resolve();
    }),
    vscode.commands.registerCommand('gongjubao.stageChange', (uri?: unknown, lineChanges?: unknown, index?: unknown, built?: unknown) => {
      const target = changeTarget(uri, lineChanges, index);
      return target ? partial.stageRanges(target.uri, target.ranges, target.wholeHunks, false, seenOf(target.shown, built)) : Promise.resolve();
    }),
  );

  // REQ-EDT-030, REQ-EDT-031: add a path to `.gitignore` or to `.git/info/exclude`.
  const ignore = new IgnoreActions(manager);
  /**
   * What the user pointed at, however the menu says it.
   *
   * The Explorer hands over `(uri, uris)` — the clicked resource and the whole selection
   * (REQ-EDT-032); the changes tree hands over one node; the palette hands over nothing,
   * and then the action falls back to the active editor.
   */
  /**
   * The selection to carry into a remote link, or none (REQ-EDT-050).
   *
   * **Only when the link is for the file the selection is in.** Right-clicking a row in the
   * Explorer while a different file is open and has lines selected would otherwise produce a
   * `#L10-L20` fragment for a file nobody selected anything in — a URL that looks right and
   * points somewhere nobody asked about, which REQ-EDT-051 refuses on the same principle.
   */
  /** Every non-empty selection in the target's editor, top to bottom (Bitbucket Server links them all). */
  const lineRangeOf = (
    editor: vscode.TextEditor | undefined,
    target: vscode.Uri,
  ): vscode.Selection[] =>
    editor && editor.document.uri.toString() === target.toString()
      ? editor.selections.filter((selection) => !selection.isEmpty).sort((a, b) => a.start.line - b.start.line)
      : [];

  const resourcesOf = (argument?: unknown, selection?: unknown): vscode.Uri[] => {
    // REQ-CMT-090: from a Changes row, each row it acts on, as its file.
    if (rowIdOf(argument) !== null) {
      return changesPage.rowsOf(argument).flatMap((row) => filesIn(row)).flatMap((row) => (row.entry ? [changesView.uriFor(row.entry)] : []));
    }
    if (Array.isArray(selection) && selection.length > 0) {
      return selection.filter((item): item is vscode.Uri => item instanceof vscode.Uri);
    }
    if (argument instanceof vscode.Uri) return [argument];
    if (argument === undefined) return [];
    const target = locate(argument);
    return target ? [vscode.Uri.file(`${target.root}/${target.path}`)] : [];
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('gongjubao.addToGitignore', (argument?: unknown, selection?: unknown) =>
      ignore.add('gitignore', resourcesOf(argument, selection)),
    ),
    vscode.commands.registerCommand('gongjubao.addToExclude', (argument?: unknown, selection?: unknown) =>
      ignore.add('exclude', resourcesOf(argument, selection)),
    ),
  );

  // REQ-DIF-010: the general comparison command set.
  //
  // REQ-DIF-040: `logRepositoryRoot` is what makes a right-click in the log resolve to a file
  // at all. It is the same rule the log itself uses to decide whose history it is showing —
  // `repositoriesInScope`, shared rather than copied, because the two answers must agree
  // about which repository the commit under the cursor belongs to.
  /**
   * A command's commit: the one it was given, else the Log's selected commit, else a word
   * about where to pick one.
   */
  const commitOrSelection = (commit: unknown): string | undefined => {
    const target = typeof commit === 'string' ? commit : graph.selectedHash ?? undefined;
    if (!target) void safeWindow.showInformationMessage(vscode.l10n.t('Select a commit in the Log first.'));
    return target;
  };

  const logRepositoryRoot = (): string | undefined =>
    repositoriesInScope(
      manager.all,
      repositoryScope.roots(manager.all.map((repository) => repository.workspacePath)),
    )[0]?.root;
  // REQ-DIF-114: the Compare view, shown while a comparison is open.
  const comparisons = new Comparisons(manager.git, (on) => { void contextKeys.update({ 'gongjubao.comparing': on }); });
  const comparePage = new ComparePage(context.extensionUri, comparisons);
  const setCompareFlat = (flat: boolean) => {
    comparisons.setFlatten(flat);
    return contextKeys.update({ 'gongjubao.compareFlat': flat });
  };
  /**
   * REQ-DIF-114: the folder a command was handed, which Compare with Branch or Tag… narrows a root to: the repository
   * itself (no folder), an Explorer folder, or a Changes folder or section, by the files under it.
   */
  const locateFolder = async (node?: unknown): Promise<{ root: string; folder?: string } | undefined> => {
    if (node instanceof vscode.Uri) {
      if (node.scheme !== 'file') return undefined;
      const own = manager.all.find((repository) => samePath(repository.root, node.fsPath));
      if (own) return { root: own.root };
      const stat = await Promise.resolve(vscode.workspace.fs.stat(node)).catch(() => undefined);
      if (!stat || (stat.type & vscode.FileType.Directory) === 0) return undefined;
      const at = manager.locate(node);
      if (!at) return undefined;
      // A symbolic link of the repository to a folder is one entry in git, compared by its target path as a file is.
      const entry = workingEntry(at.root, at.path);
      return entry !== null && 'link' in entry ? undefined : { root: at.root, folder: at.path };
    }
    const row = changesPage.rowOf(node);
    if (!row || (row.kind !== 'directory' && row.kind !== 'section' && row.kind !== 'repository')) return undefined;
    const first = (each: TreeNode): TreeNode['entry'] => each.entry ?? each.children.map(first).find(Boolean);
    const entry = first(row);
    const root = entry ? manager.absoluteRoot(entry.repository) : undefined;
    if (!entry || !root) return undefined;
    // ponytail: a section in a window of several repositories narrows to its first file's; per repository when asked.
    if (row.kind === 'section' || row.kind === 'repository') return { root };
    const folder = repositoryPathOf({ ...entry, path: row.path });
    return folder === '' ? { root } : { root, folder };
  };
  context.subscriptions.push(
    comparisons,
    comparePage,
    vscode.window.registerWebviewViewProvider(ComparePage.viewId, comparePage, { webviewOptions: { retainContextWhenHidden: false } }),
    // DESIGN §11.6: live, listed again on each refresh cycle, so also on an edit that leaves the status letters as they were.
    manager.onDidRefresh((roots) => { void comparisons.refresh(roots); }),
    vscode.commands.registerCommand('gongjubao.compare.viewAsList', () => setCompareFlat(true)),
    vscode.commands.registerCommand('gongjubao.compare.viewAsTree', () => setCompareFlat(false)),
    ...registerComparisons({ manager, diffs, locate, logRepositoryRoot, compare: comparisons, comparePage, locateFolder, console: gitConsole, changesRow: () => changesPage.rowOf(undefined) }));

  // REQ-SYN-001…003, REQ-SYN-010…011: fetch, auto-fetch and pull.
  const fetcher = new Fetcher(manager, output);
  const puller = new Puller(manager, output);
  const updater = new Updater(manager, diffs, gitConsole, output);
  const pusher = new Pusher(manager, updater, output);
  // A rejected push of a branch Modify or Drop rewrote does not offer the update that undoes it.
  pusher.rewrotePushed = (root, branch, tracking) => rewriteMarks.rewrotePushed(root, branch, tracking);
  // REQ-SYN-039: the temporary worktree goes under the extension's own storage, never beside
  // the repository — it is the one structure here that can outlive the command that made it.
  const publisher = new Publisher(manager, context.globalStorageUri, output);
  const creator = new BranchCreator(manager);
  const switchPage = new SwitchPage(context, output);
  const checkout = new Checkout(manager, output, switchPage);
  const remover = new BranchRemover(manager, output);
  // The page finds the nested repositories with Delete's walk; `management` is read when a page opens, after this.
  const worktreePage: WorktreePage = new WorktreePage(context, output, manager, (root) => management.nestedIn(root), (args) => gitConsole.revealFailed(args),
    (repository, { path, branch }, page) => management.removeWorktree({ path, branch, head: '', locked: false, prunable: null }, repository, page));
  const management: BranchManagement = new BranchManagement(manager, output, worktreePage);
  const sequencer = new Sequencer(context.globalStorageUri, context.extensionUri);
  // Review mode (design §4.2): a dry-run sandbox kept for a window is swept a day later.
  if (!getExecutor().sandboxStorage(context.globalStorageUri.fsPath)) output.warn('The dry-run sandbox folder in the global storage is a symbolic link: no dry run will be built there.');
  void sweepSandboxes(context.globalStorageUri.fsPath).catch((error: unknown) => output.warn(`Could not sweep old dry-run sandboxes: ${String(error)}`));
  const rebaseEditor = new RebaseEditor(context);
  const rewrite = new RewriteOperations(manager, output, sequencer, rebaseEditor);
  // REQ-RWR-005: Modify Commit's marks and its part in the commit message view.
  rewrite.marks = rewriteMarks;
  // No commit command amends or commits while a Modify waits; Commit is its Amend.
  const modifyWaitingIn = (repository: Repository): string | null => {
    const mark = rewriteMarks.get(repository.root, repository.gitDir);
    return mark?.kind === 'modify' && !mark.amended ? mark.commit.slice(0, 8) : null;
  };
  changesView.modifyWaiting = (repository) => modifyWaitingIn(repository) !== null;
  runner.modifyWaiting = () => {
    const waiting = rewrite.waitingModify();
    const mark = waiting ? rewriteMarks.get(waiting.root, waiting.gitDir) : undefined;
    return mark ? mark.commit.slice(0, 8) : null;
  };
  rewrite.modifyHooks = {
    start: (text) => message.startModifying(text),
    message: () => ({ text: message.committableMessage, signOff: message.signOffAtCommit }),
    stop: () => message.stopModifying(),
  };
  context.subscriptions.push(manager.onDidChange(() => void rewrite.settleModify()));
  const apply = new ApplyOperations(manager, gitConsole, (target, args, title, page) => rewrite.planRebase(target, args, title, title, page), () => rebaseEditor.showOpen());
  const conflicts = new ConflictOperations(manager, output, context.workspaceState);
  conflicts.modifyWaiting = modifyWaitingIn;
  // A stopped planned rebase continues with its plan, held until it ends.
  conflicts.plannedRebase = (repository) => sequencer.planned(repository.root, repository.gitDir);
  context.subscriptions.push(manager.onDidChange(() =>
    // Asked of the disk, not of the state: a refresh begun before the rebase started can publish
    // after it stopped.
    sequencer.releaseEnded((root) => manager.all.some((each) => each.root === root && existsSync(join(each.gitDir, 'rebase-merge'))))));
  const stash = new StashOperations(manager, output, changesPage.stashes);
  /** An apply that conflicts opens the Changes tab, which lists the conflicts. */
  const applyStash = async (repository: Repository, sha: string, pop = false): Promise<void> => {
    if (await stash.applyStash(repository, sha, pop)) changesPage.showTab('changes');
  };
  /** A command on a row of the Stashes tab: the clicked row, else the first selected. */
  const onStashRow = (run: (repository: Repository, sha: string) => unknown) => (row?: unknown): unknown => {
    const node = changesPage.stashes?.rowOf(row);
    return node && 'entry' in node ? run(node.repository, node.entry.sha) : undefined;
  };
  /** REQ-SHV-011: the selected files, or the clicked one outside the selection; of one stash. */
  const applyStashedFiles = async (row?: unknown): Promise<void> => {
    const files = (changesPage.stashes?.rowsOf(row) ?? []).filter((node): node is StashFileNode => node.kind === 'file');
    const [first] = files;
    if (!first) return;
    if (files.some((node) => node.entry.sha !== first.entry.sha || node.repository !== first.repository)) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} was not started: the selected files are from more than one stash. Nothing was changed. Select files of one stash.', vscode.l10n.t('Apply Selected Files')));
      return;
    }
    if (await stash.applyFiles(first.repository, first.entry.sha, first.content, files.map((node) => node.file))) changesPage.showTab('changes');
  };
  const onStashFile = (run: (node: StashFileNode) => unknown) => (row?: unknown): unknown => {
    const node = changesPage.stashes?.rowOf(row);
    return node?.kind === 'file' ? run(node) : undefined;
  };
  /** REQ-CMT-083: the files of these rows as one stash per repository. */
  const stashNodes = (rows: readonly TreeNode[], title?: string): Promise<void> => {
    const entries = [...new Map(rows.flatMap((row) => filesIn(row)).flatMap((file) => (file.entry ? [file.entry] : []))
      .map((entry) => [`${entry.repository}\0${entry.path}`, entry])).values()];
    const groups = [...new Set(entries.map((entry) => entry.repository))].flatMap((workspacePath) => {
      const repository = manager.all.find((each) => each.workspacePath === workspacePath);
      const mine = entries.filter((entry) => entry.repository === workspacePath);
      if (!repository) return [];
      const only = rows.length === 1 ? rows[0] : undefined;
      const what = only?.kind === 'file' && mine.length === 1
        ? { file: (mine[0] as (typeof mine)[number]).path }
        : { count: mine.length, place: only?.kind === 'directory' ? only.path : basename(repository.root) };
      return [{ repository, paths: [...new Set(mine.map((entry) => repositoryPathOf(entry)))], untracked: mine.some((entry) => entry.status === 'unversioned'), what }];
    });
    return stash.stashRows(groups, title);
  };
  /** Stash All; with a filter on (REQ-CMT-106), of the files the view shows, under a name that says so. */
  const stashShown = () => manager.inOrder(vscode.l10n.t('Stash All'), 'stashAll', () => (changesView.narrowed
    ? stashNodes(changesView.getChildren().flatMap(filesIn).filter((file) => file.section !== 'ignored'), vscode.l10n.t('Stash All (Filtered)'))
    : stash.stashAll()));
  // REQ-SHV-020, REQ-SHV-023: Save Patch… and Copy Diff on a commit, from the Log (hash) or a
  // file's History (hash, file URI, and `whole` for its whole-commit rows, where the file only names the repository).
  const commitPatchCommand = (run: (repository: Repository, hash: string, path: string | null) => Promise<void>) =>
    async (hash?: unknown, file?: unknown, whole?: unknown): Promise<void> => {
      if (!isCommitHash(hash)) return;
      const located = typeof file === 'string' ? manager.locate(vscode.Uri.parse(file)) : undefined;
      const repository = located
        ? manager.all.find((each) => each.root === located.root)
        : await repositoryOfCommit(manager, hash, logRepositoryRoot());
      if (!repository) return;
      await run(repository, hash, whole === true ? null : located?.path ?? null);
    };
  /** Create Patch of a commit (its hash), or of the local changes; a text that is no hash is neither. */
  const createPatchCommand = (toClipboard: boolean) => async (commit?: unknown): Promise<void> => {
    if (typeof commit === 'string' && !isCommitHash(commit)) return;
    await stash.createPatch({ toClipboard, ...(typeof commit === 'string' ? { commit } : {}), paths: selectedPaths() });
  };
  const mergeEditor = new MergeEditor(context, manager, (repository) => conflicts.paneTitlesFor(repository), tokens, output);
  // REQ-CNF-033: the walk's next file, in the Changes tree's order.
  mergeEditor.nextToMerge = (repository) => mergeableConflicts(changesView.conflictRows, repository.workspacePath);
  mergeEditor.nothingToMerge = (repository) => conflicts.resolveConflicts(repository);
  mergeEditor.lastStaged = (repository, progress) => conflicts.continueOperation(repository, progress);
  /**
   * REQ-CNF-032: the repository a command's root argument names. Undefined
   * when none was given (the palette); null when it names no open repository, and then the
   * command does nothing: falling back to another repository ran Continue there.
   */
  const repositoryByRoot = (root: unknown): Repository | null | undefined => {
    if (root === undefined) return undefined;
    const found = manager.all.find((each) => each.root === root);
    // Only a string is quoted; any other value is named by its type (a circular object made JSON.stringify throw).
    if (!found) output.warn(`A command named ${typeof root === 'string' ? JSON.stringify(root) : `a ${typeof root}`} as its repository, which is not an open one; nothing was done.`);
    return found ?? null;
  };
  context.subscriptions.push(mergeEditor);
  // A document's conflict-marker-size, from its repository; 7 outside one.
  const markerSizeOfUri = async (uri: vscode.Uri): Promise<number> => {
    const located = manager.locate(uri);
    return located ? markerSizeAt(manager.git, located.root, located.path) : 7;
  };
  const conflictLenses = new ConflictLenses(markerSizeOfUri);
  const branches = new BranchesPopup(manager, context.workspaceState, output, {
    // REQ-BRN-021 and REQ-BRN-030: the popup's plain checkout and delete are replaced by
    // the ones that ask, rather than having a second set added beside them.
    // REQ-BRN-070: with `branchOperationsOnAllRoots` on, the four branch operations act on
    // every repository, after the divergence warning; otherwise on the one in scope.
    checkout: async (ref, repository, page) => {
      const done: string[] = [];
      for (const each of await branchTargets(manager, repository, page)) {
        const outcome = await checkout.checkout(ref, each, { isBranch: true, page, done });
        if (outcome === 'changed' || outcome === 'stopped') return;
        if (outcome === 'done') done.push(each.identity.label);
      }
    },
    create: async (startPoint, repository, page) => {
      const roots = await branchTargets(manager, repository, page);
      if (roots.length > 0) await creator.create(startPoint, roots, page);
    },
    remove: (branch, repository, page) => remover.delete(branch, repository, page),
    // REQ-APL-001…013: WP-2.4's merge and rebase were bare git commands; these are the
    // ones with the options, the guards and the reporting.
    merge: async (branch, repository, page) => apply.merge(branch, await branchTargets(manager, repository, page)),
    rebase: async (upstream, repository, page) => apply.rebase(upstream, await branchTargets(manager, repository, page), page),
  });
  // REQ-SYN-037: Commit-and-Push shows the review when the settings ask it to.
  runner.useReviewedPush((repository) => pusher.push(repository, false, undefined, changesPage));
  /** A row or chip on a local branch pushes that branch, in the repository the row names; anything else, the checked-out one. */
  const pushOn = (force: boolean) => onRef((page, row) => {
    const ref = asBranchArgument(row);
    return pusher.push(invokedOn(ref), force, pushedBranch(branchRefFrom(ref)), page);
  });
  context.subscriptions.push(
    fetcher,
    registerRowCommand('gongjubao.fetch', (row?: unknown) => fetcher.fetch(fetchScope(invokedOn(row)))),
    vscode.commands.registerCommand('gongjubao.fetchAllRemotes', () => fetcher.fetch({ all: true })),
    registerPageCommand('gongjubao.pull', onRef((page, row) => puller.pull(invokedOn(row), page))),
    // REQ-SYN-012: Update Project's fan-out with the Pull button's default; the results, for tests.
    vscode.commands.registerCommand('gongjubao.pullAll', () => updater.pullAll()),
    // REQ-SYN-014: the pull-with-rebase run's Continue (only with no conflict left) and Cancel (every repository back).
    vscode.commands.registerCommand('gongjubao.continuePullRebase', () => updater.continueRun()),
    vscode.commands.registerCommand('gongjubao.cancelPullRebase', () => updater.cancelRun()),
    // REQ-SYN-020: one command, every repository, one summary.
    vscode.commands.registerCommand('gongjubao.updateProject', (row?: unknown) => updater.update(invokedOn(row))),
    // REQ-SYN-030…036: push, and force push as a separate command so the safe one is
    // never one mis-click away from the destructive one.
    registerPageCommand('gongjubao.push', pushOn(false)),
    registerPageCommand('gongjubao.forcePush', pushOn(true)),
    // Commit, then Force Push with its own confirmation (REQ-SYN-034, REQ-SYN-035).
    vscode.commands.registerCommand('gongjubao.commitAndForcePush', () => commitInOrder(vscode.l10n.t('Commit and Force Push'), async () => {
      const repository = manager.all[0];
      if (await runner.commit({ push: false, page: changesPage })) await pusher.push(repository, true, undefined, changesPage);
    })),
    // REQ-SYN-038: the same push, with one commit's refspec in place of the branch's.
    registerPageCommand('gongjubao.pushUpToCommit', (page, commit?: unknown) =>
      typeof commit === 'string' ? pusher.pushUpTo(commit, undefined, page) : pusher.push()),
    // REQ-SYN-039: a detached temporary worktree, a cherry-pick, a push and a removal.
    registerPageCommand('gongjubao.addCommitsToRemoteBranch', (page, ...commits: unknown[]) =>
      publisher.addCommits(commits.filter((commit): commit is string => typeof commit === 'string'), undefined, page)),
    // REQ-SET-011: a changed interval takes effect without a reload, which for a timer
    // means restarting it rather than reading the value at the next tick.
    onDidChange(() => fetcher.start()),
  );
  fetcher.start();

  // REQ-BRN-060: a view, because a worktree's state is something to see rather than ask for.
  const worktrees = new WorktreesView(manager, management);
  // A page, which draws its own choice (shaded) and lets a second click unchoose it.
  const worktreesTree = new WorktreesPage(context.extensionUri, worktrees);
  rowPages.push(worktreesTree);
  context.subscriptions.push(
    worktrees,
    worktreesTree,
    vscode.window.registerWebviewViewProvider(WorktreesPage.viewId, worktreesTree, { webviewOptions: { retainContextWhenHidden: false } }),
    // REQ-LOG-106: a worktree is a checkout of a repository, so selecting one scopes to
    // the repository it belongs to. Selecting nothing clears the scope, exactly as the
    // Repositories view does — two views, one rule.
    worktreesTree.onDidChangeSelection((event) => {
      // A repository heading (several repositories) scopes to that repository; a row to its
      // repository's workspace path, never its filesystem path (`worktreeScope`).
      repositoryScope.set(worktreeScope(event.selection[0], manager.all));
    }),
  );

  // REQ-ARC-010: the graph is a webview, because a TreeView cannot draw a line between
  // two rows and the lines are the graph.
  // Constructed before the graph, and that ordering is the point: REQ-HIS-030 has the log
  // open a file's history, so the graph takes `history.show` as a constructor argument.
  // A closure capturing a `const` declared further down would work — it is only *called*
  // later — but this file has already been bitten once by a forward reference that was
  // legal only by the order of two statements far apart. `HistoryView` needs the manager
  // and nothing else, so there is no reason to leave that trap lying around.
  const history = new HistoryView(manager, context.extensionUri, diffs);
  history.onScope = (scope) => void contextKeys.update({ 'gongjubao.historyAllBranches': scope === 'allBranches' });
  history.followComparison(sideBySide);
  // The History row menu is VS Code's own; its items reach the view as the drawn menu's messages did.
  context.subscriptions.push(
    setHistoryMenu((id, row) => history.runMenuItem(id, row)),
    // The History-only items (HISTORY_NATIVE_MENU; three also in the Log's FILE_MENU): nothing to run without a row's context.
    registerMenuCommand('gongjubao.historyCherryPickChange', () => undefined),
    registerMenuCommand('gongjubao.historyCherryPickLines', () => undefined),
    registerMenuCommand('gongjubao.historyRevertChange', () => undefined),
    registerMenuCommand('gongjubao.historyRevertLines', () => undefined),
    registerMenuCommand('gongjubao.historyCompareVersions', () => undefined),
    registerMenuCommand('gongjubao.historyCopyFilePatch', () => undefined),
    registerMenuCommand('gongjubao.historySaveFilePatch', () => undefined),
    registerMenuCommand('gongjubao.historyBlameRevision', () => undefined),
    // The Log-only items of the column-header menu (COLUMN_MENU).
    registerMenuCommand('gongjubao.logShowRepositoryColumn', () => undefined),
    registerMenuCommand('gongjubao.logHideRepositoryColumn', () => undefined),
    registerMenuCommand('gongjubao.logShowAuthorColumn', () => undefined),
    registerMenuCommand('gongjubao.logHideAuthorColumn', () => undefined),
    registerMenuCommand('gongjubao.logShowDateColumn', () => undefined),
    registerMenuCommand('gongjubao.logHideDateColumn', () => undefined),
    registerMenuCommand('gongjubao.logShowHashColumn', () => undefined),
    registerMenuCommand('gongjubao.logHideHashColumn', () => undefined),
    registerMenuCommand('gongjubao.logResetColumns', () => undefined),
  );
  const graph = new GraphView(context, manager, diffs, (uri) => history.show(uri));
  // REQ-TW-021: the log follows the Repositories view's selection, through the same scope the
  // changes tree reads. Nothing selected is every repository, which is what REQ-TW-004 has
  // always required and this surface had never done — it showed `all[0]`.
  //
  // Subscribed here rather than beside the changes tree's own subscription, which is written
  // before `graph` exists: a closure over a `const` not yet initialised throws on the first
  // event rather than at build time, and this one is reached by an ordinary selection click.
  graph.scope = repositoryScope;
  graph.output = output;
  // `reload`, not `refresh`: a selection changes which repositories are *shown*, not what
  // they are, and a rescan here costs REQ-PERF-001's whole budget twice over.
  // Only when the scope changes whose history is shown.
  context.subscriptions.push(repositoryScope.onDidChangeScope(() => void graph.scopeChanged()));
  // What the views hold of a repository was read without its configuration until the user trusted it.
  context.subscriptions.push(folderTrust.onDidTrust(() => void graph.refresh()));
  // A repository that was left alone is a repository of the window from now on.
  const readWithheld = () => { if (manager.withheld.length > 0) void manager.rescan(); };
  context.subscriptions.push(
    folderTrust.onDidTrust(readWithheld),
    vscode.workspace.onDidGrantWorkspaceTrust(readWithheld),
    vscode.commands.registerCommand('gongjubao.trustWithheld', () => vscode.workspace.isTrusted
      ? manager.withheld[0] !== undefined && vscode.commands.executeCommand('gongjubao.addRepository', manager.withheld[0])
      : vscode.commands.executeCommand('workbench.trust.manage')),
  );
  // The Log's header names the worktree chosen in Worktrees, while that choice is what scopes the
  // window (a Repositories pick since replaces it, and the name goes).
  graph.scopeName = () => {
    const chosen = worktreesTree.selection[0];
    if (!chosen || JSON.stringify(worktreeScope(chosen, manager.all)) !== JSON.stringify(repositoryScope.current)) return '';
    return 'path' in chosen ? basename(chosen.path) : chosen.label;
  };
  context.subscriptions.push(
    repositoryScope.onDidChangeScope(() => graph.describe()),
    worktreesTree.onDidChangeSelection(() => graph.describe()),
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(GraphView.viewId, graph, {
      // The webview keeps its own scroll and selection through `setState` instead
      // (REQ-ARC-033): retaining the context holds the whole DOM in memory, and for a
      // long history that is the expensive way to do the same thing.
      webviewOptions: { retainContextWhenHidden: false },
    }),
  );

  // REQ-LOG-030…040, REQ-LOG-080…082: the log's filters, picker, highlighters and
  // navigation. Commands rather than webview-only affordances, so the command palette and
  // the keybindings reach them like every other action here.
  context.subscriptions.push(
    vscode.commands.registerCommand('gongjubao.goToRef', () => graph.goToRef()),
    registerMenuCommand('gongjubao.goToParent', () => graph.goTo('parent')),
    registerMenuCommand('gongjubao.goToChild', () => graph.goTo('child')),
    vscode.commands.registerCommand('gongjubao.focusTextFilter', () => graph.focusTextFilter()),
    vscode.commands.registerCommand('gongjubao.resetLogFilters', () => graph.resetFilters()),
    vscode.commands.registerCommand('gongjubao.filterByBranch', (refs?: unknown) =>
      graph.filterByBranch(Array.isArray(refs) ? refs.filter((ref): ref is string => typeof ref === 'string') : undefined)),
    // REQ-LOG-118: by user and by signature. They combine with the others conjunctively
    // (REQ-LOG-030).
    vscode.commands.registerCommand('gongjubao.filterByUser', (users?: unknown) =>
      graph.filterByUser(Array.isArray(users) ? users.filter((user): user is string => typeof user === 'string') : undefined)),
    vscode.commands.registerCommand('gongjubao.filterBySignature', (states?: unknown) =>
      graph.filterBySignature(Array.isArray(states)
        ? states.filter((state): state is 'verified' | 'unverified' => state === 'verified' || state === 'unverified')
        : undefined)),
    vscode.commands.registerCommand('gongjubao.toggleCompactGraph', () => graph.toggleCompactGraph()),
    vscode.commands.registerCommand('gongjubao.toggleCollapseLinearBranches', () => graph.toggleCollapseLinearBranches()),
    vscode.commands.registerCommand('gongjubao.expandLinearBranches', () => graph.toggleCollapseLinearBranches()),
    vscode.commands.registerCommand('gongjubao.filterByPath', (paths?: unknown) =>
      graph.filterByPath(Array.isArray(paths) ? paths.filter((path): path is string => typeof path === 'string') : undefined)),
    vscode.commands.registerCommand('gongjubao.filterByDate', (range?: unknown) =>
      graph.filterByDate(typeof range === 'object' && range !== null ? range as { since?: string; until?: string } : undefined)),
    vscode.commands.registerCommand('gongjubao.toggleHighlighter', () => graph.toggleHighlighter()),
    vscode.commands.registerCommand('gongjubao.openAnotherLogTab', () => graph.openAnotherTab()),
    // REQ-LOG-104: an explicit Refresh, re-reading refs and reloading the page.
    vscode.commands.registerCommand('gongjubao.refreshLog', () => graph.refresh()),
    // REQ-LOG-090's Inspect group.
    registerMenuCommand('gongjubao.copyRevisionNumber', async (hash?: unknown) => {
      // REQ-BLM-024: from blame it is the annotated line's commit. The line-number menu hands
      // over `{ lineNumber, uri }`, the palette (shown only while blame is) nothing, and the
      // Log a hash. The blame cases do not fall through to the Log's selection, which would
      // copy a commit the user is not looking at.
      // The name, the address and the subject of a commit are in the hover of blame, where this command can be a link's:
      // any other text would be the author's, on the user's clipboard.
      if (typeof hash === 'string' && !isCommitHash(hash)) return;
      const editor = vscode.window.activeTextEditor;
      const fromLine = typeof hash === 'object' && hash !== null && 'lineNumber' in hash && 'uri' in hash
        ? blame.commitAt((hash as { uri: vscode.Uri }).uri, Number((hash as { lineNumber: number }).lineNumber))
        : null;
      const fromCaret = hash === undefined && editor
        ? blame.commitAt(editor.document.uri, editor.selection.active.line + 1)
        : null;
      const fromBlame = typeof hash === 'object' && hash !== null
        || (hash === undefined && editor !== undefined && blame.isAnnotated(editor.document.uri));
      if (fromBlame && !fromLine && !fromCaret) {
        // An uncommitted line has no revision, and the Log's selection is not an answer.
        void vscode.window.setStatusBarMessage(vscode.l10n.t('This line is not committed yet'), 3000);
        return;
      }
      const revision = typeof hash === 'string' ? hash : fromLine ?? fromCaret ?? graph.selectedHash;
      if (!revision) return;
      await vscode.env.clipboard.writeText(revision);
      void vscode.window.setStatusBarMessage(vscode.l10n.t('Copied {0}', revision.slice(0, 8)), 3000);
    }),
  );

  // REQ-HIS-001…021, REQ-EDT-050…051: history, the revision filesystem and remote links.
  //
  // REQ-HIS-032 made this a webview: a `TreeItem` carries no content, so an inline diff with
  // selectable lines cannot live in a row. The view's own visibility drives the tracking.
  const historyRegistration = vscode.window.registerWebviewViewProvider(HistoryView.viewId, history, {
    // REQ-ARC-033, as the graph does: the accordion keeps its open row through `setState`
    // rather than holding a hidden DOM in memory.
    webviewOptions: { retainContextWhenHidden: false },
  });
  const revisions = new RevisionFileSystem(executor, (root) => manager.serves(root));
  const remoteLinks = new RemoteLinks(manager);
  const activeUri = () => vscode.window.activeTextEditor?.document.uri;

  /**
   * REQ-EDT-056: the commit Open Commit on Remote and Copy Commit Link act on, and its repository. A hash
   * from the Log, and from the History and the blame hover with the file; `{ lineNumber, uri }` from the blame gutter;
   * nothing from the palette, the Log's selected commit.
   */
  const remoteCommit = async (given: unknown, file: unknown): Promise<{ root: string; hash: string } | undefined> => {
    const line = typeof given === 'object' && given !== null && 'lineNumber' in given && 'uri' in given
      ? given as { lineNumber: number; uri: vscode.Uri } : undefined;
    const hash = line ? blame.commitAt(line.uri, Number(line.lineNumber)) : commitOrSelection(given);
    if (line && !hash) {
      void vscode.window.setStatusBarMessage(vscode.l10n.t('This line is not committed yet'), 3000);
      return undefined;
    }
    // A full object id; the Log, the History and blame send one.
    const full = remoteCommitHash(hash);
    if (full === null) return undefined;
    const near = line?.uri ?? (typeof file === 'string' ? vscode.Uri.parse(file) : undefined);
    const repository = await repositoryOfCommit(manager, full, near ? manager.locate(near)?.root : logRepositoryRoot());
    return repository ? { root: repository.root, hash: full } : undefined;
  };
  context.subscriptions.push(
    history,
    historyRegistration,
    vscode.workspace.registerFileSystemProvider(RevisionFileSystem.scheme, revisions, {
      isReadonly: true,
      isCaseSensitive: true,
    }),
    // From the Log's file list it also names the commit the file was chosen in, which the
    // history then looks for — and says so, offering every branch, when the current branch
    // does not contain it (REQ-HIS-003).
    registerMenuCommand('gongjubao.showHistory', async (uri?: vscode.Uri, hash?: unknown) => {
      const target = uri ?? activeUri();
      if (!target) return;
      await history.show(target);
      if (typeof hash === 'string' && isCommitHash(hash)) await history.revealCommit(hash);
    }),
    // From an annotation's hover (REQ-BLM-010) it names the file and the line; from a menu it
    // is the selection.
    vscode.commands.registerTextEditorCommand('gongjubao.showHistoryForSelection',
      (editor, _edit, file?: unknown, line?: unknown) => {
        const shown = typeof file === 'string'
          ? vscode.window.visibleTextEditors.find((each) => each.document.uri.toString() === file)
          : undefined;
        const target = shown ?? editor;
        if (typeof line === 'number' && Number.isInteger(line) && line >= 1) {
          target.selection = new vscode.Selection(line - 1, 0, line - 1, 0);
        }
        return history.showForSelection(target);
      }),
    /**
     * REQ-BLM-010: Show Diff for This Commit — the annotated file, as that commit changed it,
     * against the commit's first parent. `gongjubao.showDiff` is the working tree against
     * the index, which is another thing.
     */
    registerMenuCommand('gongjubao.showCommitDiffForFile', async (hash?: unknown, file?: unknown) => {
      if (!isCommitHash(hash) || typeof file !== 'string') return;
      const located = manager.locate(vscode.Uri.parse(file));
      if (!located) return;
      const parents = (await manager.git.text(['rev-list', '--parents', '-n', '1', '--end-of-options', hash],
        { cwd: located.root })).trim().split(' ').slice(1);
      const { left, right } = commitDiffRevisions(hash, parents, located.repository.formats.object);
      await diffs.openDiff({
        repositoryRoot: located.root,
        path: located.path,
        left: { kind: 'commit', rev: left },
        right: { kind: 'commit', rev: right },
      });
    }),
    vscode.commands.registerCommand('gongjubao.toggleHistoryAllBranches', () => history.toggleAllBranches()),
    vscode.commands.registerCommand('gongjubao.showCurrentBranchInHistory', () => history.toggleAllBranches()),
    // REQ-HIS-007: the same view, bounded above by the commit the user came from.
    vscode.commands.registerCommand('gongjubao.historyUpToHere',
      async (hash?: unknown, path?: unknown) => {
        if (typeof hash !== 'string' || typeof path !== 'string') return;
        const repository = await repositoryOfCommit(manager, hash, logRepositoryRoot());
        if (!repository) return;
        await history.show(vscode.Uri.file(`${repository.root}/${path}`), { until: hash });
      }),
    registerMenuCommand('gongjubao.showAllAffected', (hash?: unknown) => {
      const revision = typeof hash === 'string' ? hash : graph.selectedHash;
      return revision ? history.showAllAffected(revision) : Promise.resolve();
    }),
    // REQ-DIF-043: apply or revert one hunk of the diff on screen, into the working tree.
    vscode.commands.registerCommand('gongjubao.applyHunk', () => applyHunkFromDiff(manager, false)),
    vscode.commands.registerCommand('gongjubao.revertHunk', () => applyHunkFromDiff(manager, true)),
    registerMenuCommand('gongjubao.showFileAtRevision', openAtRevision),
    /**
     * REQ-LOG-112: the same act, under the id the log's file menu asks for.
     *
     * `FILE_ACTIONS` lists `openAtRevision`, `revertFile` and `copyPath`, and
     * `refreshAvailableActions` filters that list against the commands actually registered —
     * so an entry with no registration is dropped from the menu **silently**. All three were,
     * which is why two could not be selected and the third had not been noticed. The filter
     * is right; the registrations were missing.
     *
     * This one delegates rather than duplicating: two ids may name one behaviour, but they
     * must not be two implementations of it.
     */
    registerMenuCommand('gongjubao.openAtRevision', openAtRevision),
    registerMenuCommand('gongjubao.copyPath', async (_hash?: unknown, path?: unknown) => {
      if (typeof path !== 'string' || path === '') return;
      await vscode.env.clipboard.writeText(path);
      void vscode.window.setStatusBarMessage(vscode.l10n.t('Copied'), 2000);
    }),
    registerPageCommand('gongjubao.revertFile', (page, hash?: unknown, path?: unknown) =>
      fileChangesAtCommit(manager, typeof hash === 'string' ? hash : '', typeof path === 'string' ? path : '',
        'revert', logRepositoryRoot(), page)),
    registerPageCommand('gongjubao.applyFileChanges', (page, hash?: unknown, path?: unknown) =>
      fileChangesAtCommit(manager, typeof hash === 'string' ? hash : '', typeof path === 'string' ? path : '',
        'apply', logRepositoryRoot(), page)),
    // REQ-HIS-020: the commit as a folder of its own, in a window of its own.
    registerMenuCommand('gongjubao.showRepositoryAtRevision', async (hash?: unknown) => {
      const commit = typeof hash === 'string' ? hash : graph.selectedHash;
      const repository = commit ? await repositoryOfCommit(manager, commit, logRepositoryRoot()) : undefined;
      if (repository) await management.openCommit(repository, commit!);
    }),
    registerPageCommand('gongjubao.getVersion', (page, hash?: unknown, path?: unknown) => {
      if (typeof hash !== 'string' || typeof path !== 'string') return Promise.resolve();
      return history.getVersion(hash, path, page);
    }),
    /**
     * REQ-EDT-052: Open on Remote and Copy Link to Remote, from the menus and the palette.
     * `core/history/remote-url.ts` resolves GitHub, GitLab,
     * Bitbucket and Azure DevOps, cloud and self-hosted alike because the origin comes from
     * the remote rather than from a list of public hostnames, and the selection becomes a
     * line-range fragment.
     *
     * `resourcesOf` rather than a bare `Uri` parameter, so a row in the changes tree resolves
     * to its file: a tree node is not a `Uri`, and a `Uri` signature would silently
     * fall through to whichever editor happened to be active — acting on a different file
     * than the one clicked, which is the failure mode REQ-DIF-040 was written about.
     */
    registerMenuCommand('gongjubao.openOnRemote', (argument?: unknown, selection?: unknown) => {
      const editor = vscode.window.activeTextEditor;
      const target = resourcesOf(argument, selection)[0] ?? editor?.document.uri;
      if (!target) return Promise.resolve();
      return remoteLinks.open(target, lineRangeOf(editor, target));
    }),
    vscode.commands.registerCommand('gongjubao.copyLinkToRemote', (argument?: unknown, selection?: unknown) => {
      const editor = vscode.window.activeTextEditor;
      const target = resourcesOf(argument, selection)[0] ?? editor?.document.uri;
      if (!target) return Promise.resolve();
      return remoteLinks.copyLink(target, lineRangeOf(editor, target));
    }),
    registerMenuCommand('gongjubao.openCommitOnRemote', async (given?: unknown, file?: unknown) => {
      const target = await remoteCommit(given, file);
      if (target) await remoteLinks.openCommit(target.root, target.hash);
    }),
    registerMenuCommand('gongjubao.copyCommitLink', async (given?: unknown, file?: unknown) => {
      const target = await remoteCommit(given, file);
      if (target) await remoteLinks.copyCommitLink(target.root, target.hash);
    }),
    // REQ-HIS-004: "Show in VCS Log" selects the commit in the Log, resetting filters if
    // it is filtered out — REQ-LOG-080's rule, reached from a different surface.
    registerMenuCommand('gongjubao.selectInLog', async (hash?: unknown) => {
      if (typeof hash !== 'string') return;
      await vscode.commands.executeCommand(`${GraphView.viewId}.focus`);
      await graph.reveal(hash);
    }),
  );

  // REQ-DIF-020…031: diff options, external tools and the three-way viewer.
  const threeWay = new ThreeWayView(context, manager, tokens);
  context.subscriptions.push(threeWay);

  // REQ-BRN-080…083: the Branches view, below Repositories.
  const branchList = new BranchListView(manager, management, repositoryScope);
  // A page, which draws what is chosen (shaded) and lets a second click, Space or Enter unchoose it.
  const branchListTree = new BranchesPage(context.extensionUri, branchList);
  for (const page of [changesPage, comparePage, worktreesTree, branchListTree]) {
    page.instead = () => {
      const notice = manager.withheldNotice();
      return notice && { text: notice.text, links: [{ label: notice.button, command: notice.command }] };
    };
    context.subscriptions.push(manager.onDidChangeWithheld(() => page.publish()));
  }
  rowPages.push(branchListTree);
  // DESIGN.md §11.2: the view's description names the repository it lists, when it lists one.
  const describeBranchList = () => {
    const shown = branchList.shown();
    branchListTree.description = shown.length === 1 ? shown[0]!.identity.label : '';
  };
  describeBranchList();
  /**
   * REQ-BRN-086: the Branches rows a command acts on: the selection when the clicked row is in it, else the row; from a
   * key (no row), the view's selection. By tree id, since a row handed back need not be the object the view made.
   */
  const branchRowKey = (node: BranchListNode) => branchList.getTreeItem(node).id ?? '';
  const listedIn = (row: unknown, selection: unknown) => {
    const chosen = Array.isArray(selection) ? selection as BranchListNode[] : row === undefined ? [...branchListTree.selection] : undefined;
    return actedOn(row as BranchListNode | undefined, chosen, branchRowKey).filter(isListedBranch);
  };
  /** The selected Branches rows a delete acts on, those of the kind the menu offered it for (`when`'s viewItem). */
  const selectedOf = (row: unknown, selection: unknown, viewItem: RegExp): BranchListNode[] =>
    Array.isArray(selection) && selection.every(isListedBranch)
      ? listedIn(row, selection).filter((each) => viewItem.test(branchList.getTreeItem(each).contextValue ?? ''))
      : [];
  /** The rows' branch names by the repository each row names (REQ-BRN-083). */
  const namesByRepository = (rows: readonly BranchListNode[]): Map<Repository | undefined, string[]> => {
    const groups = new Map<Repository | undefined, string[]>();
    for (const row of rows) {
      const ref = asBranchArgument(row);
      const named = branchRefFrom(ref);
      if (named) groups.set(invokedOn(ref), [...(groups.get(invokedOn(ref)) ?? []), named.name]);
    }
    return groups;
  };
  context.subscriptions.push(
    branchList,
    branchListTree,
    vscode.window.registerWebviewViewProvider(BranchesPage.viewId, branchListTree, { webviewOptions: { retainContextWhenHidden: false } }),
    // REQ-BRN-085: *gone* as a decoration on the row's label.
    vscode.window.registerFileDecorationProvider(branchList),
    repositoryScope.onDidChangeScope(describeBranchList),
    manager.onDidChange(describeBranchList),
    // REQ-BRN-082: a click, Enter or a multi-selection replaces the Log's branch filter.
    branchListTree.onDidChangeSelection((event) => {
      const names = branchList.filterFor(event.selection);
      if (names) void vscode.commands.executeCommand('gongjubao.filterByBranch', names);
    }),
    // REQ-BRN-081: every opening of a Remote section asks the server (its first read asks too, for one
    // restored open, which no expand event announces).
    branchListTree.onDidExpandElement((event) => {
      const node = event.element;
      if (node.kind === 'section' && node.section === 'server' && node.remote) void branchList.askServer(node.root, node.remote);
    }),
    vscode.commands.registerCommand('gongjubao.branchList.refresh', () => branchList.refresh()),
    // The native tree's Collapse All, which a page has to draw itself.
    vscode.commands.registerCommand('gongjubao.branchList.collapseAll', () => branchListTree.collapseAll()),
    registerRowCommand('gongjubao.branchList.refreshRemote', (node?: BranchListNode) => {
      if (node && (node.kind === 'section' || node.kind === 'status') && node.remote) return branchList.askServer(node.root, node.remote);
      // REQ-BRN-084: from the title bar's `…`, every remote of the repositories shown.
      return node === undefined ? branchList.askServers() : undefined;
    }),
    // REQ-BRN-084: Search Branches. A pick reveals and selects the row, so the Log filters to it (REQ-BRN-082).
    vscode.commands.registerCommand('gongjubao.branchList.search', async () => {
      const rows = branchList.branchRows();
      const several = new Set(rows.map((row) => row.root)).size > 1;
      const label = (row: (typeof rows)[number]) => (row.kind === 'server' ? `${row.remote}/${row.row.name}` : row.ref.name);
      const where = (row: (typeof rows)[number]) => [
        row.kind === 'local' ? vscode.l10n.t('Local') : row.kind === 'remote' ? row.remote : vscode.l10n.t('Remote {0}', row.remote),
        several ? manager.all.find((each) => each.root === row.root)?.identity.label ?? row.root : '',
      ].filter(Boolean).join(' · ');
      const picked = await vscode.window.showQuickPick(rows.map((row) => ({ label: label(row), description: where(row), row })), {
        title: vscode.l10n.t('Search Branches'), placeHolder: vscode.l10n.t('Select a branch to show in the view'), matchOnDescription: true,
      });
      if (picked) await branchListTree.reveal(picked.row, { select: true, focus: true });
    }),
    // REQ-BRN-084: Group by Prefix, the `…` menu's two turns of the setting.
    vscode.commands.registerCommand('gongjubao.branchList.groupByPrefix', () =>
      vscode.workspace.getConfiguration('gongjubao.branches').update('groupByPrefix', true, vscode.ConfigurationTarget.Global)),
    vscode.commands.registerCommand('gongjubao.branchList.ungroup', () =>
      vscode.workspace.getConfiguration('gongjubao.branches').update('groupByPrefix', false, vscode.ConfigurationTarget.Global)),
    // REQ-BRN-083: Copy Branch Name(s), Ctrl+C in the view.
    registerRowCommand('gongjubao.branchList.copyName', async (row?: unknown, selection?: unknown) => {
      const rows = listedIn(row ?? branchListTree.selection[0], selection ?? branchListTree.selection);
      if (rows.length > 0) await vscode.env.clipboard.writeText(copiedNames(rows));
    }),
    // REQ-BRN-087: a Repositories row's branch, or a Log branch chip's name.
    registerMenuCommand('gongjubao.copyBranchName', async (target?: unknown) => {
      const name = branchNameToCopy(target);
      if (name) await vscode.env.clipboard.writeText(name);
      else void safeWindow.showInformationMessage(vscode.l10n.t('No branch is checked out.'));
    }),
    // REQ-BRN-083: the F2 key renames a local branch, through the popup's Rename.
    registerRowCommand('gongjubao.branchList.rename', (row?: unknown) => {
      const node = (row ?? branchListTree.selection[0]) as BranchListNode | undefined;
      return node && node.kind === 'local' ? vscode.commands.executeCommand('gongjubao.renameBranch', node) : undefined;
    }),
    // REQ-BRN-083: one server branch into its remote-tracking ref, then (Fetch and Checkout) out.
    // REQ-BRN-086: Fetch This Branch on the selection, one fetch per remote.
    registerRowCommand('gongjubao.branchList.fetchBranch', (row?: unknown, selection?: unknown) => fetchListed(listedIn(row, selection), false)),
    registerRowCommand('gongjubao.branchList.fetchAndCheckout', (row?: BranchListNode) => fetchListed(row ? [row] : [], true, branchListTree.asks(row))),
    // REQ-BRN-083: two selected rows open the two-commit comparison; three, the three-pane view.
    registerRowCommand('gongjubao.branchList.compare', (row?: unknown, selection?: unknown) => compareListed(listedIn(row, selection))),
  );
  const fetchListed = async (rows: readonly BranchListNode[], thenCheckout: boolean, page?: Asking): Promise<void> => {
    const groups = new Map<string, Extract<BranchListNode, { kind: 'server' }>[]>();
    for (const row of rows) if (row.kind === 'server') groups.set(`${row.root}\0${row.remote}`, [...groups.get(`${row.root}\0${row.remote}`) ?? [], row]);
    for (const group of groups.values()) {
      const { root, remote } = group[0]!;
      const repository = manager.all.find((each) => each.root === root);
      if (!repository) continue;
      const names = group.map((each) => each.row.name);
      const result = await manager.git.run(fetchBranchArgs(remote, names), { cwd: root, intent: 'mutate' });
      await branchList.refresh();
      if (result.exitCode !== 0) {
        if (!result.cancelled) void safeWindow.showErrorMessage(vscode.l10n.t('Could not fetch {0}: {1}.', names.join(', '), gitReason(result)));
        continue;
      }
      await branchList.askServer(root, remote);
      if (thenCheckout) await checkout.checkout(`${remote}/${names[0]}`, repository, { page });
    }
  };
  const compareListed = async (listed: ReturnType<typeof listedIn>): Promise<void> => {
    const root = listed[0]?.root;
    const revisions = listed.map(revisionOf);
    if (root === undefined || listed.some((each) => each.root !== root) || revisions.some((each) => each === null)) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Select two or three fetched branches of one repository to compare them.'));
      return;
    }
    const [a, b, c] = revisions as string[];
    const names = listed.map((each) => (each.kind === 'server' ? `${each.remote}/${each.row.name}` : each.ref.name));
    if (listed.length === 2) {
      const [left, right] = await Promise.all([resolveRef(manager.git, root, a!), resolveRef(manager.git, root, b!)]);
      if (left === '' || right === '') return;
      if (left === right) {
        void safeWindow.showInformationMessage(vscode.l10n.t('{0} and {1} are the same commit, so there is nothing to compare.', names[0]!, names[1]!));
        return;
      }
      await vscode.commands.executeCommand('gongjubao.compareVersions', left, right);
      return;
    }
    if (listed.length !== 3) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Select two or three fetched branches of one repository to compare them.'));
      return;
    }
    // The three tips side by side, the middle one as the base column, for a file that differs between them.
    const differing = async (from: string, to: string) => (await manager.git.text(['diff', '--name-only', '--end-of-options', from, to, '--'], { cwd: root }))
      .split('\n').filter(Boolean);
    const files = [...new Set([...await differing(a!, b!), ...await differing(b!, c!)])].sort();
    if (files.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('{0}, {1} and {2} have the same files, so there is nothing to compare.', names[0]!, names[1]!, names[2]!));
      return;
    }
    const path = files.length === 1 ? files[0] : await vscode.window.showQuickPick(files, {
      title: vscode.l10n.t('Compare {0}, {1} and {2}', names[0]!, names[1]!, names[2]!),
      placeHolder: vscode.l10n.t('Select a file that differs between them'),
    });
    if (!path) return;
    await threeWay.show(path, { ours: a!, base: b!, theirs: c! }, { ours: names[0]!, base: names[1]!, theirs: names[2]! }, { root });
  };
  // REQ-DIF-055, REQ-DIF-073, REQ-CNF-042: every key the diff and merge
  // views name is a contributed keybinding, scoped to that view, and its tooltip reads the key
  // from the bindings. The command reaches the view in front; the page does what its button does.
  const keyLabels = new KeyLabels(context);
  sideBySide.keyLabel = keyLabels.label;
  // REQ-DIF-106: the menu item, the key and the toolbar button only where chat is there to take the selection —
  // known by its command, asked again when extensions change (a chat extension installed or removed).
  // REQ-DIF-121: Open File in the diff's title bar, while a column is a working-tree file that exists.
  sideBySide.onWorkingFile = (exists) => void contextKeys.update({ 'gongjubao.diffWorkingFile': exists });
  const chatAvailable = async () => {
    sideBySide.chatAvailable = (await vscode.commands.getCommands(true)).includes('workbench.action.chat.open');
    await contextKeys.update({ 'gongjubao.chatAvailable': sideBySide.chatAvailable });
  };
  void chatAvailable();
  context.subscriptions.push(vscode.extensions.onDidChange(() => void chatAvailable()));
  threeWay.keyLabel = keyLabels.label;
  mergeEditor.keyLabel = keyLabels.label;
  // REQ-DIF-107: Alt+Z wraps the three tab kinds together, for this session, without the setting.
  const wordWrap = new WordWrap([sideBySide, threeWay, mergeEditor]);
  sideBySide.wordWrap = threeWay.wordWrap = mergeEditor.wordWrap = wordWrap;
  // REQ-DIF-113: the columns' editing keys are the user's, for VS Code's own editor commands.
  const editorKeys = new EditorKeys(keyLabels, [sideBySide, threeWay, mergeEditor]);
  sideBySide.editorKeys = threeWay.editorKeys = mergeEditor.editorKeys = editorKeys;
  context.subscriptions.push(editorKeys);
  context.subscriptions.push(wordWrap, vscode.commands.registerCommand('gongjubao.diffView.toggleWordWrap', () => wordWrap.toggle()));
  // REQ-SET-020: the welcome page, once per user, and on request. Its Shortcuts group lists
  // the conflicts at first start; REQ-DIF-055's notice announces only later ones, once each.
  // Neither in the test host: the tests drive `ask` against their own state.
  const extensionInfo = {
    version: String(context.extension.packageJSON.version),
    uri: context.extensionUri,
    manifest: manifestAt(context.extension.packageJSON as { contributes?: { configuration?: unknown } }, context.extensionUri),
    host: vscode.env.remoteName,
  };
  const firstRun = new FirstRun(context.globalState, extensionInfo, keyLabels);
  context.subscriptions.push(
    firstRun,
    vscode.commands.registerCommand('gongjubao.openSettings', () => firstRun.open()),
  );
  if (context.extensionMode !== vscode.ExtensionMode.Test) {
    void firstRun.ask().then((opened) => { if (!opened) return keyLabels.announce(context.globalState); });
    // REQ-GIT-087: a git older than its line's security release is named once; the user can dismiss it for good.
    void adviseGitSecurity(getExecutor(), context.globalState);
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('gongjubao.diffView.previousChange', () => { sideBySide.key('previousChange'); threeWay.key(-1); }),
    vscode.commands.registerCommand('gongjubao.diffView.nextChange', () => { sideBySide.key('nextChange'); threeWay.key(1); }),
    vscode.commands.registerCommand('gongjubao.diffView.copyToLeft', () => sideBySide.key('copyToLeft')),
    vscode.commands.registerCommand('gongjubao.diffView.copyToRight', () => sideBySide.key('copyToRight')),
    vscode.commands.registerCommand('gongjubao.diffView.applyAllFromLeft', () => sideBySide.key('applyAllFromLeft')),
    vscode.commands.registerCommand('gongjubao.diffView.applyAllFromRight', () => sideBySide.key('applyAllFromRight')),
    // REQ-BLM-032: the commit of the caret's line, in the two-column diff only.
    vscode.commands.registerCommand('gongjubao.diffView.showLineCommit', () => sideBySide.key('showLineCommit')),
    // REQ-DIF-106: the side-by-side view's selection, as the working-tree file at its lines, to chat.
    vscode.commands.registerCommand('gongjubao.diffView.addSelectionToChat', () => sideBySide.addSelectionToChat()),
    // REQ-DIF-104: the title-bar switch between VS Code's editors and this extension's views.
    ...viewSwitchCommands(sideBySide, mergeEditor, diffs.ownNative, (row) => {
      const entry = rowIdOf(row) !== null ? changesPage.rowOf(row)?.entry : undefined;
      return entry ? changesView.uriFor(entry) : undefined;
    }),
    vscode.commands.registerCommand('gongjubao.merge.previousConflict', () => mergeEditor.key('previous')),
    vscode.commands.registerCommand('gongjubao.merge.nextConflict', () => mergeEditor.key('next')),
    vscode.commands.registerCommand('gongjubao.merge.acceptLeft', () => mergeEditor.key('accept', 'left')),
    vscode.commands.registerCommand('gongjubao.merge.acceptRight', () => mergeEditor.key('accept', 'right')),
    vscode.commands.registerCommand('gongjubao.merge.acceptBoth', () => mergeEditor.key('accept', 'both')),
  );
  const externalTools = new ExternalTools(manager);
  // REQ-DIF-092: a staged file's comparison follows the file — two columns or three.
  const stagedFollow = new StagedFollow(manager, {
    two: { view: sideBySide, open: (root, path) => diffs.openDiff({ repositoryRoot: root, path, left: HEAD, right: INDEX }) },
    three: {
      view: threeWay,
      open: (root, path) => threeWay.show(path, { ours: 'HEAD', base: ':0', theirs: null }, { ours: 'HEAD', base: 'Staged', theirs: 'Local' }, { root }),
    },
  });
  context.subscriptions.push(stagedFollow);
  context.subscriptions.push(
    // REQ-CMT-022's `Compare HEAD, Staged and Local Version` is already registered above,
    // where the changes tree's comparisons live — registering a second handler for it made
    // activation fail outright with "command already exists", which every tier-2 test
    // caught at once. This surface is reached through `showThreeWay` instead, so there is
    // one command and one place it is implemented.
    vscode.commands.registerCommand('gongjubao.showThreeWay',
      (path?: unknown, ours?: unknown, base?: unknown, theirs?: unknown, root?: unknown) => {
        if (typeof path !== 'string') return Promise.resolve();
        return threeWay.show(path, {
          ours: typeof ours === 'string' ? ours : 'HEAD',
          base: typeof base === 'string' ? base : ':1',
          theirs: typeof theirs === 'string' ? theirs : ':3',
        }, {}, {
          // REQ-DIF-051: the conflict view colours a block changed on both sides as a conflict;
          // REQ-DIF-061: the caller names the repository when there is more than one.
          conflicts: true,
          ...(typeof root === 'string' ? { root } : {}),
        });
      }),
    // REQ-DIF-021: the policy is a per-surface view state, flipped while reading.
    vscode.commands.registerCommand('gongjubao.setIgnorePolicy', async () => {
      const picked = await vscode.window.showQuickPick(
        IGNORE_POLICIES.map((policy) => ({ label: IGNORE_POLICY_LABELS[policy], policy })),
        { title: vscode.l10n.t('Ignore Changes') },
      );
      if (!picked) return;
      // ponytail: the Log's changed files are the surface git's flags can change; the
      // commit and blame surfaces of REQ-DIF-021 diff in the native editor or have their own
      // setting (blame.ignoreWhitespace). Per-surface pickers when those read it.
      await context.workspaceState.update(surfaceStateKey('log'), picked.policy);
      await graph.refresh();
    }),
    vscode.commands.registerCommand('gongjubao.externalDiff', (uri?: vscode.Uri) =>
      externalTools.diff(uri ?? vscode.window.activeTextEditor?.document.uri)),
    vscode.commands.registerCommand('gongjubao.externalMerge', (uri?: vscode.Uri) =>
      externalTools.merge(uri ?? vscode.window.activeTextEditor?.document.uri)),
  );

  // REQ-BLM-001…015: per-line blame annotation.
  // The Log is opened first, as Show in VCS Log does; it may never have been.
  const { blame, disposables: blameCommands } = registerBlame(manager, async (hash) => {
    await vscode.commands.executeCommand(`${GraphView.viewId}.focus`);
    await graph.reveal(hash);
  });
  blameVisible = (editor) => blame.shows(editor);
  // REQ-LOG-137: changed keys change what git answers, so both forget the signatures they drew.
  context.subscriptions.push(signatureTrust.onDidChange(() => { blame.forgetSignatures(); void graph.reload({ quiet: true }); }));
  // The key is published on every editor switch; blame toggling in the *same* editor changes
  // it too, and nothing else would tell the menu.
  context.subscriptions.push(blame.onDidChangeAnnotations(() => void publishActiveFile()));
  context.subscriptions.push(...blameCommands);
  /**
   * REQ-BLM-034: ignore a revision in blame from a Log or History row. The Log
   * hands over its selection's hashes, the History a hash and the row's file, which names the
   * repository. The commit stays listed; the annotations on screen are blamed again.
   */
  const ignoreTarget = async (args: readonly unknown[]) => {
    const hashes = args.filter(isCommitHash);
    const file = args.find((arg): arg is string => typeof arg === 'string' && !isCommitHash(arg));
    const preferred = file ? manager.locate(vscode.Uri.parse(file))?.root : logRepositoryRoot();
    const repository = hashes[0] ? await repositoryOfCommit(manager, hashes[0], preferred) : undefined;
    return repository ? { root: repository.root, hashes } : undefined;
  };
  context.subscriptions.push(
    registerMenuCommand('gongjubao.addToIgnoreRevsFile', async (...args: unknown[]) => {
      const target = await ignoreTarget(args);
      if (!target || !await addToIgnoreRevsFile(manager.git, target.root, target.hashes)) return;
      // The write fired `onDidChangeBlameOptions`: the annotations and the comparisons' strips ask again.
      await Promise.all([graph.refresh(), history.refreshIgnored()]);
    }),
    registerMenuCommand('gongjubao.ignoreRevisionForSession', async (...args: unknown[]) => {
      const target = await ignoreTarget(args);
      if (!target) return;
      blame.hideRevisions(target.hashes);
      // What the menu item's tooltip said, now that VS Code's menu has none (DESIGN §7.4).
      void safeWindow.showInformationMessage(vscode.l10n.t(
        'Blame skips {0} until the window closes or Restore Hidden Revisions runs. Nothing was written.',
        target.hashes.map((hash) => hash.slice(0, 8)).join(', ')));
    }),
  );
  /**
   * REQ-EDT-057: the pull request a commit came from. The Log hands over a hash, the History a
   * hash and the row's file, the blame line-number menu `{ lineNumber, uri }`, and the palette nothing (the caret's
   * blamed commit, else the Log's selection), as Copy Revision Number reads them.
   */
  const pullRequests = new PullRequests(manager, context.secrets);
  const branchOnRemote = async (target: unknown, what: 'branch' | 'pullRequest'): Promise<void> => {
    const row = invokedOn(target);
    const name = branchNameToCopy(target);
    const root = row?.root ?? logRepositoryRoot();
    if (!name || !root) {
      void safeWindow.showInformationMessage(vscode.l10n.t('No branch is checked out.'));
      return;
    }
    const given = typeof target === 'object' && target !== null ? (target as { kind?: unknown }).kind : undefined;
    const kind = typeof given === 'string' ? given : 'localBranch';
    await (what === 'branch' ? pullRequests.openBranch(root, name, kind) : pullRequests.openForBranch(root, name, kind));
  };
  const currentRoot = () => {
    const uri = activeUri();
    return (uri ? manager.locate(uri)?.root : undefined) ?? logRepositoryRoot();
  };
  context.subscriptions.push(
    registerMenuCommand('gongjubao.openPullRequest', async (first?: unknown, file?: unknown) => {
      const editor = vscode.window.activeTextEditor;
      const line = typeof first === 'object' && first !== null && 'lineNumber' in first && 'uri' in first
        ? first as { lineNumber: number; uri: vscode.Uri } : undefined;
      const caret = first === undefined && editor && blame.isAnnotated(editor.document.uri) ? editor : undefined;
      const hash = typeof first === 'string' ? first
        : line ? blame.commitAt(line.uri, Number(line.lineNumber))
          : caret ? blame.commitAt(caret.document.uri, caret.selection.active.line + 1) : graph.selectedHash;
      if (!hash || !isCommitHash(hash)) {
        void vscode.window.setStatusBarMessage(vscode.l10n.t('No commit to find a pull request for'), 3000);
        return;
      }
      const uri = line?.uri ?? caret?.document.uri ?? (typeof file === 'string' ? vscode.Uri.parse(file) : undefined);
      const preferred = uri ? manager.locate(uri)?.root : logRepositoryRoot();
      const repository = await repositoryOfCommit(manager, hash, preferred);
      if (repository) await pullRequests.open(repository.root, hash);
    }),
    // REQ-EDT-058: a Repositories row's branch, or a Log branch chip's (in the Log's repository).
    registerMenuCommand('gongjubao.openBranchOnRemote', (target?: unknown) => branchOnRemote(target, 'branch')),
    registerMenuCommand('gongjubao.openPullRequestForBranch', (target?: unknown) => branchOnRemote(target, 'pullRequest')),
    vscode.commands.registerCommand('gongjubao.setPullRequestToken', () => pullRequests.setToken(currentRoot())),
    vscode.commands.registerCommand('gongjubao.clearPullRequestToken', () => pullRequests.clearToken(currentRoot())),
  );
  // Dump Diagnostics reads these when the user runs it in a window that has stuck.
  context.subscriptions.push(
    ...registerDiagnostics(),
    reportState('git', () => manager.git.diagnostics()),
    reportState('log', () => graph.diagnostics()),
    reportState('history', () => ({ messages: history.messages.report() })),
    reportState('sideBySide', () => ({ messages: sideBySide.messages.report() })),
    reportState('blame', () => blame.diagnostics()),
    reportState('repositories', () => manager.all.map((repository) => ({
      root: repository.root, operation: repository.state.operation, branch: repository.state.branch ?? null,
    }))),
  );

  // REQ-LOG-101…103: the commit index. `globalStorageUri` rather than the workspace, so
  // an index is not written into somebody's repository.
  const indexer = new CommitIndexer(context.globalStorageUri, executor);
  indexer.output = output;
  // REQ-PERF-006: the log consults the index before it walks (`matching()`).
  graph.index = indexer;
  /**
   * REQ-LOG-101, REQ-PERF-006: the index is **maintained**, not waited for.
   *
   * It was built only by `gongjubao.resumeIndexing`, a command a user has no reason to run,
   * so in practice no repository ever had one — and REQ-LOG-101's acceptance is stated *"with
   * the index built"*. This was tried once before and reverted: holding the records resident
   * took `IT-PERF-003` from under its 250 MB budget to 280 MB. They are released after the
   * file is written now, and `matchingFor` reads them back when a filter needs them, so the
   * cost is 45 MB on disk rather than 30 MB of heap.
   *
   * `build` reads the saved header first and returns without walking when it is current, so
   * the walk happens once per repository and every later activation pays a small read. Not
   * awaited, for the reason `arrangeOnce` is not: activation is measured against 200 ms
   * (REQ-PERF-004) and must not spend it walking somebody's history.
   */
  /**
   * What the indexes were last maintained against, so a change that cannot have moved a commit
   * costs nothing (REQ-PERF-008).
   */
  let indexedAgainst: readonly HistorySignal[] | undefined;
  const maintainIndex = (): void => {
    /**
     * **Sixty-one `spawn` calls in one tick, on every change event.**
     *
     * `build` returns early for a repository whose saved header is current — but it finds that
     * out by asking git for the refs, and `spawn` is synchronous work on the calling thread.
     * Measured by the stress pass on 61 repositories: **296 ms** of extension host inside one
     * `onDidChange`, which is the whole of that event's fan-out and six times REQ-PERF-008's
     * budget, while the log's own page costs 12 ms.
     *
     * Two guards, and the first one removes the work rather than spreading it. Most change
     * events are a working-tree difference — a save — and cannot have moved a commit, so
     * there is nothing for an index to be stale against; `historyCouldHaveChanged` is the same
     * predicate the log uses for the same reason. When something *has* moved, the builds run
     * through the pool instead of all at once, so the burst is bounded by
     * `DEFAULT_CONCURRENCY` rather than by how many repositories the workspace happens to have.
     */
    const signals = historySignals(manager.all);
    if (!historyCouldHaveChanged(indexedAgainst, signals)) return;
    indexedAgainst = signals;
    /**
     * **One at a time** (REQ-PERF-014), not `DEFAULT_CONCURRENCY` of them.
     *
     * Eight concurrent builds finish no sooner in any way a user can see — the index is read
     * when a filter needs it, not when it lands — and on a workspace of large repositories they
     * cost eight times the contention for five minutes, blocking other commands such as
     * showing or hiding annotations. Measured: one full build of a
     * 250 000-commit repository is ~60 s of git and 1.3 s of blocked host; eight of those at once
     * block the machine somebody is working on.
     */
    void mapWithConcurrency(manager.all, async (repository) => {
      await indexer.build(repository).catch((error: unknown) => {
        output.warn(`Log indexing failed for ${repository.identity.label}: ${String(error)}`);
      });
    }, 1);
  };

  context.subscriptions.push(
    indexer,
    // A repository added later gets an index too; `build` returns early for the ones whose
    // saved header is still current, so this costs a small read per change rather than a walk.
    manager.onDidChange(() => maintainIndex()),
    vscode.commands.registerCommand('gongjubao.resumeIndexing', async () => {
      const repository = manager.all[0];
      if (repository) await indexer.resume(repository);
    }),
    vscode.commands.registerCommand('gongjubao.showBigRepositories', async () => {
      // REQ-LOG-103: list them *with the rule that caught each one*, and offer to enable.
      const rows: { label: string; description: string; repository: typeof manager.all[number] }[] = [];
      for (const repository of manager.all) {
        const reason = await indexer.disabledReason(repository);
        if (reason) rows.push({ label: repository.identity.label, description: localise(reason), repository });
      }
      if (rows.length === 0) {
        void safeWindow.showInformationMessage(vscode.l10n.t('Every repository has log indexing enabled.'));
        return;
      }
      const picked = await vscode.window.showQuickPick(rows, {
        title: vscode.l10n.t('Repositories with Disabled Indexing'),
        placeHolder: vscode.l10n.t('Select one to index it anyway'),
      });
      if (picked) await indexer.resume(picked.repository);
    }),
  );

  // REQ-EDT-010…012.
  const statusBar = new StatusBar(manager);
  // REQ-EDT-011: `noteFetch` after every fetch, or the tooltip says "never this session".
  context.subscriptions.push(statusBar, fetcher.onDidFetch(() => statusBar.noteFetch()));

  context.subscriptions.push(
    // REQ-TW-002: focus the container, or hand focus back to the editor if it already has it.
    vscode.commands.registerCommand('gongjubao.showGitPanel', () =>
      toggleContainer('gongjubao.repositories', 'workbench.view.extension.gongjubao-git'),
    ),
    vscode.commands.registerCommand('gongjubao.showCommitView', () =>
      toggleContainer('gongjubao.changes', 'workbench.view.extension.gongjubao-commit'),
    ),
    vscode.commands.registerCommand('gongjubao.setRepositoryScope', async () => {
      // REQ-LOG-106: the filter narrows the Log and Changes too, as a row selection does.
      const scope = await repositoriesView.pickScope();
      if (scope) repositoryScope.set(scope);
    }),
    // REQ-TW-013: the extension provides the search, because TreeViewOptions has none.
    vscode.commands.registerCommand('gongjubao.searchRepositories', () => repositoriesView.search()),
    /**
     * REQ-GIT-002: *"add one discovery missed"*.
     *
     * The registry records the repository and `reconcile` keeps it across rescans. The
     * command sits in the Repositories view's title bar.
     *
     * A folder dialog rather than a text box: the value is a path that must exist, and a
     * picker cannot mistype one.
     */
    vscode.commands.registerCommand('gongjubao.addRepository', async (given?: unknown) => {
      // **The path is an argument when there is one**, and the dialog is what fills it in
      // otherwise. Not a convenience: a command whose only input is a modal folder picker
      // cannot be exercised by any test, and REQ-TST-054 is the rule that a command which is
      // hard to test is the one most likely to be broken. The same shape as `showBranches`
      // and the comparison commands, for the same reason.
      const folder = typeof given === 'string' ? vscode.Uri.file(given)
        : given instanceof vscode.Uri ? given
          : (await vscode.window.showOpenDialog({
            canSelectFiles: false,
            canSelectFolders: true,
            canSelectMany: false,
            openLabel: vscode.l10n.t('Add Repository'),
            title: vscode.l10n.t('Select a repository discovery did not find'),
          }))?.[0];
      if (!folder) return;
      if (folder.scheme !== 'file') {
        // REQ-ARC-042: a real filesystem only, and saying so beats adding an entry that can
        // never resolve.
        void safeWindow.showWarningMessage(
          vscode.l10n.t('{0} is not on this machine\'s filesystem.', folder.fsPath));
        return;
      }
      const repository = resolveAt(manager.trust.files, folder.fsPath);
      if (!repository) {
        // One without a working tree, or in a folder that cannot be listed, is never a row. Git takes it, so the message
        // about it leads here, and the answer counts.
        const withheld = manager.trust.withheldFrom(folder.fsPath);
        if (withheld?.root === real(folder.fsPath)) {
          await manager.trust.askToAdd(withheld);
          return;
        }
        // Checked before it is recorded: an entry that resolves to nothing would sit in the
        // registry looking added, and REQ-GIT-002's own wording is about repositories.
        void safeWindow.showWarningMessage(
          vscode.l10n.t('{0} is not a Git repository — it has no readable .git.', folder.fsPath));
        return;
      }
      if (await manager.askToAdd(repository)) await manager.add(folder.fsPath);
    }),
    /**
     * REQ-GIT-002's other half: *"disable a discovered repository"*.
     *
     * Disabling rather than
     * deleting the entry is what makes it survive: a *discovered* repository removed from the
     * registry would simply be found again by the next walk, so "removed" has to be a
     * recorded decision. The way back is **Add Repository…** on the same folder, which
     * re-enables an entry it already has rather than adding a second one.
     */
    vscode.commands.registerCommand('gongjubao.removeRepository', async (row?: unknown) => {
      const repository = invokedOn(row);
      if (!repository) {
        void safeWindow.showWarningMessage(
          vscode.l10n.t('Select a repository in the Repositories view to remove.'));
        return;
      }
      await manager.setEnabled(repository.root, false);
    }),
    vscode.commands.registerCommand('gongjubao.searchWorktrees', () => worktrees.search()),
    // REQ-BRN-001: replaces WP-0.7's read-only placeholder, which existed only to give
    // the status-bar branch widget something to open.
    vscode.commands.registerCommand('gongjubao.showBranches', (row?: unknown) => branches.show(invokedOn(row))),
    /**
     * REQ-LOG-121: the ten ref-chip rows, as thin commands over `BranchPopup.runAction`.
     *
     * **Routing, not a second implementation.** Every one of these already existed in the
     * branches popup against a `BranchRef`; the chip rows named ids nobody registered, so the
     * log greyed them out and REQ-LOG-121 forbids exactly that. Passing the ref is the other
     * half: a command reached from the `origin/main` chip must not then ask which branch was
     * meant.
     *
     * They stay invocable with **no** argument, because the palette and the keymap reach them
     * that way — absent a ref they behave as they did, which for these is `show()`'s picker.
     */
    //
    // Written out one per line rather than generated from `REF_CHIP_ACTIONS` — which each one
    // reads its action from, so the table is the routing it says it is — and that is
    // not style: `check-manifest` reads `registerCommand('literal')` out of the source to
    // decide what this build registers, so a loop over the table registers ten commands the
    // gate cannot see — and REQ-CMD-001's "contributed but never registered" check would
    // pass over all of them. `UT-LOG-121` asserts the two lists agree.
    registerPageCommand('gongjubao.checkoutAndRebase', onRef((page, ref) =>
      chipAction(page, ref, 'gongjubao.checkoutAndRebase'))),
    registerPageCommand('gongjubao.compareWithCurrent', onRef((page, ref) =>
      chipAction(page, ref, 'gongjubao.compareWithCurrent'))),
    registerPageCommand('gongjubao.showDiffWithWorkingTree', onRef((page, ref) =>
      chipAction(page, ref, 'gongjubao.showDiffWithWorkingTree'))),
    registerPageCommand('gongjubao.rebaseOnto', onRef((page, ref) =>
      chipAction(page, ref, 'gongjubao.rebaseOnto'))),
    registerPageCommand('gongjubao.mergeIntoCurrent', onRef((page, ref) =>
      chipAction(page, ref, 'gongjubao.mergeIntoCurrent'))),
    // REQ-BRN-086: from Branches, every selected branch in turn when the clicked row is among them.
    registerPageCommand('gongjubao.update', onRef(async (page, ref, selection) => {
      const rows = Array.isArray(selection) && selection.every(isListedBranch) ? listedIn(ref, selection) : [ref];
      for (const row of rows) await chipAction(page, row, 'gongjubao.update');
    })),
    registerPageCommand('gongjubao.renameBranch', onRef((page, ref) =>
      chipAction(page, ref, 'gongjubao.renameBranch'))),
    // From Branches with several rows selected, one question for every selected local branch, per repository.
    registerPageCommand('gongjubao.deleteBranch', onRef(async (page, ref, selection) => {
      const rows = selectedOf(ref, selection, /^branchListLocalBranch$/);
      if (rows.length < 2) return chipAction(page, ref, 'gongjubao.deleteBranch');
      for (const [repository, names] of namesByRepository(rows)) await remover.deleteMany(names, repository, page);
    })),
    // REQ-BRN-033: the one chip row with no popup action behind it. REQ-BRN-031 offers remote
    // deletion only after a local delete, so this is the only way to remove a remote branch
    // the user never checked out. Several selected remote rows, one question per repository.
    registerPageCommand('gongjubao.deleteRemoteBranch', onRef(async (page, ref, selection) => {
      const rows = selectedOf(ref, selection, /^branchList(RemoteBranch|ServerBranch\.fetched)$/);
      if (rows.length >= 2) {
        for (const [repository, names] of namesByRepository(rows)) await management.deleteRemoteBranches(names, repository, page);
        return;
      }
      const named = branchRefFrom(asBranchArgument(ref));
      return named ? management.deleteRemoteBranch(named.name, undefined, page) : Promise.resolve();
    })),
    registerPageCommand('gongjubao.deleteTag', onRef((page, ref) => {
      const named = branchRefFrom(ref);
      return named ? management.deleteTag(named.name) : management.manageTags(undefined, page);
    })),
    registerPageCommand('gongjubao.pushTag', onRef((page, ref) => {
      const named = branchRefFrom(ref);
      return named ? management.pushTag(named.name, undefined, page) : management.manageTags(undefined, page);
    })),
    // REQ-BRN-010, REQ-BRN-013: from HEAD, or from a commit, tag or branch.
    registerPageCommand('gongjubao.createBranch', onRef((page, startPoint, selection) => {
      // REQ-BRN-071: from a changed file, the repositories those changes live in — which may
      // be several, and `create` takes the list rather than asking again.
      const roots = repositoriesOf(startPoint, selection);
      // REQ-LOG-121: `refNameOf`, so New Branch From… on a chip starts from that ref rather
      // than from HEAD with a dialog that never says which.
      return creator.create(
        refNameOf(asBranchArgument(startPoint)),
        roots.length > 0 ? roots : undefined,
        page,
      );
    })),
    // REQ-BRN-020…024: check out a branch, asking rather than failing.
    // REQ-LOG-121: `refNameOf` because a ref chip sends `{name, kind}` and this reads a
    // string — without it Checkout on the `origin/main` chip opened a picker asking which
    // ref was meant, which is the thing the requirement forbids by name.
    registerPageCommand('gongjubao.checkoutBranch', onRef((page, row) => {
      const ref = asBranchArgument(row);
      const named = refNameOf(ref);
      return named ? checkout.checkout(named, invokedOn(ref), { page }) : checkout.checkoutRevision(undefined, page);
    })),
    // REQ-BRN-023, and REQ-LOG-121 for the tag chip's Checkout: a named revision is checked
    // out, and only an unnamed invocation asks for one.
    registerPageCommand('gongjubao.checkoutRevision', onRef((page, row) => {
      const named = refNameOf(row);
      return named ? checkout.checkout(named, undefined, { page }) : checkout.checkoutRevision(invokedOn(row), page);
    })),
    // REQ-TW-017: the branch on a repository row is a control, not a label.
    /**
     * REQ-BRN-071, and **one repository deliberately**.
     *
     * Creating the same branch in several is one name and one decision; *switching* several is
     * a different branch per repository and a different decision each time, which a single
     * invocation cannot represent honestly. So this takes the repository the row belongs to,
     * and a selection spanning more acts on the first — the rest are a second invocation,
     * which is what they are.
     */
    vscode.commands.registerCommand('gongjubao.switchBranch', (row?: unknown, selection?: unknown) =>
      checkout.switchBranch(repositoriesOf(row, selection)[0], branchListTree.asks(row))),
    // REQ-TW-018: the way back to the default arrangement.
    vscode.commands.registerCommand('gongjubao.resetLayout', () => resetLayout(context, output)),
    // REQ-BRN-032: the recovery view the reference implementation does not have.
    vscode.commands.registerCommand('gongjubao.recoverCommits', () => remover.recover()),
    // REQ-BRN-040…041, 050…051, 060…063.
    registerMenuCommand('gongjubao.createTag', (commit?: unknown) =>
      management.createTag(typeof commit === 'string' ? commit : undefined, invokedOn(commit)),
    ),
    vscode.commands.registerCommand('gongjubao.manageTags', () => management.manageTags(undefined, branchListTree)),
    vscode.commands.registerCommand('gongjubao.manageRemotes', (row?: unknown) =>
      management.manageRemotes(invokedOn(row), branchListTree.asks(row))),
    vscode.commands.registerCommand('gongjubao.pruneRemote', () => management.pruneRemote(undefined, branchListTree)),
    vscode.commands.registerCommand('gongjubao.deleteMergedBranches', () => remover.cleanUp(undefined, branchListTree)),
    vscode.commands.registerCommand('gongjubao.createWorktree', (branch?: unknown) =>
      management.createWorktree(typeof branch === 'string' ? branch : undefined),
    ),
    vscode.commands.registerCommand('gongjubao.pruneWorktrees', () => management.pruneWorktrees(undefined, worktreesTree)),
    // REQ-RWR-001…004, REQ-RWR-010…011: the three distinct ways to undo, and Reset.
    // Revert is registered below with merge and cherry-pick, because it rewrites nothing —
    // REQ-RWR-001 exists to stop exactly that distinction collapsing.
    registerPageCommand('gongjubao.undoCommit', async (page, commit?: unknown) => {
      const target = commitOrSelection(commit);
      if (target) await rewrite.undoCommit(target, undefined, page);
    }),
    registerPageCommand('gongjubao.dropCommits', (page, ...commits: unknown[]) =>
      rewrite.dropCommits(commits.filter((commit): commit is string => typeof commit === 'string'), undefined, page),
    ),
    registerPageCommand('gongjubao.resetToHere', (page, commit?: unknown) =>
      rewrite.resetToHere(typeof commit === 'string' ? commit : undefined, undefined, page),
    ),
    // REQ-RWR-020…023, REQ-RWR-030…031: reword, and the three ways to fold commits.
    registerPageCommand('gongjubao.editCommitMessage', async (page, commit?: unknown) => {
      const target = commitOrSelection(commit);
      if (target) await rewrite.editCommitMessage(target, undefined, page);
    }),
    // REQ-RWR-005.
    registerPageCommand('gongjubao.modifyCommit', async (page, commit?: unknown) => {
      const target = commitOrSelection(commit);
      if (target) await rewrite.modifyCommit(target, undefined, page);
    }),
    registerPageCommand('gongjubao.squashCommits', (page, ...commits: unknown[]) =>
      rewrite.squashCommits(commits.filter((commit): commit is string => typeof commit === 'string'), undefined, page),
    ),
    registerPageCommand('gongjubao.fixupTo', (page, ...commits: unknown[]) =>
      rewrite.fixupTo(commits.filter((commit): commit is string => typeof commit === 'string'), undefined, page),
    ),
    registerPageCommand('gongjubao.squashInto', (page, ...commits: unknown[]) =>
      rewrite.squashInto(commits.filter((commit): commit is string => typeof commit === 'string'), undefined, page),
    ),
    // REQ-CNF-001…005, REQ-CNF-030…031: conflicts, in the words of whatever caused them.
    // REQ-CNF-032: the Changes tree's first row names its repository by root.
    vscode.commands.registerCommand('gongjubao.resolveConflicts', async (root?: unknown) => {
      const repository = repositoryByRoot(root);
      if (repository !== null) await conflicts.resolveConflicts(repository);
    }),
    // REQ-CNF-003: both act on the whole selection. `selectedPaths` already reads the
    // view's selection rather than the clicked row, which is what makes that true — a second
    // helper here would have been a second answer to "what did the user select".
    vscode.commands.registerCommand('gongjubao.acceptYours', (node?: unknown, selected?: unknown) =>
      conflicts.acceptYours(selectedPaths(node, selected), changesPage),
    ),
    vscode.commands.registerCommand('gongjubao.acceptTheirs', (node?: unknown, selected?: unknown) =>
      conflicts.acceptTheirs(selectedPaths(node, selected), changesPage),
    ),
    // REQ-CNF-034: a delete/modify conflict row's two outcomes, on the selection too.
    vscode.commands.registerCommand('gongjubao.keepModified', (node?: unknown, selected?: unknown) =>
      conflicts.keepModified(selectedPaths(node, selected), changesPage),
    ),
    vscode.commands.registerCommand('gongjubao.keepDeleted', (node?: unknown, selected?: unknown) =>
      conflicts.keepDeleted(selectedPaths(node, selected), changesPage),
    ),
    vscode.commands.registerCommand('gongjubao.continueOperation', async (root?: unknown) => {
      const repository = repositoryByRoot(root);
      if (repository !== null) await conflicts.continueOperation(repository);
    }),
    // REQ-SHV-001…007: stash. REQ-SHV-020…022: patches, which are how a *subset* of work is
    // set aside — the specification's replacement for the shelf.
    vscode.commands.registerCommand('gongjubao.stashChanges', (row?: unknown) =>
      stash.stashChanges(invokedOn(row))),
    vscode.commands.registerCommand('gongjubao.stashSilently', () => stash.stashSilently()),
    // REQ-CMT-083: Stash on a Changes row (its files, per repository) and Stash All in its title bar.
    vscode.commands.registerCommand('gongjubao.stashRow', (node?: unknown, selected?: unknown) =>
      onRows(vscode.l10n.t('Stash'), 'stashRow', node, selected, (rows) => stashNodes(rows), true)),
    vscode.commands.registerCommand('gongjubao.stashAll', () => stashShown()),
    vscode.commands.registerCommand('gongjubao.stashAllFiltered', () => stashShown()),
    vscode.commands.registerCommand('gongjubao.showStash', (row?: unknown) =>
      stash.showStash(invokedOn(row))),
    // REQ-SHV-009, REQ-SHV-011: the Stashes tab's menus and row actions.
    vscode.commands.registerCommand('gongjubao.applyStash', onStashRow((repository, sha) => applyStash(repository, sha))),
    vscode.commands.registerCommand('gongjubao.popStash', onStashRow((repository, sha) => applyStash(repository, sha, true))),
    vscode.commands.registerCommand('gongjubao.dropStash', onStashRow((repository, sha) => stash.run('drop', repository, sha))),
    vscode.commands.registerCommand('gongjubao.branchFromStash', onStashRow((repository, sha) => stash.run('branch', repository, sha))),
    vscode.commands.registerCommand('gongjubao.showStashDiff', onStashRow((repository, sha) => stash.run('diff', repository, sha))),
    vscode.commands.registerCommand('gongjubao.compareStashWithLocal', onStashRow((repository, sha) => stash.run('local', repository, sha))),
    vscode.commands.registerCommand('gongjubao.clearStashes', onStashRow((repository) => stash.clearStashes(repository))),
    vscode.commands.registerCommand('gongjubao.copyStashRevision', onStashRow((_repository, sha) => vscode.env.clipboard.writeText(sha))),
    vscode.commands.registerCommand('gongjubao.applyStashedFiles', applyStashedFiles),
    vscode.commands.registerCommand('gongjubao.applyStashedFile', applyStashedFiles),
    vscode.commands.registerCommand('gongjubao.openStashedFile', onStashFile((node) => diffs.openDiff(stashedWithLocal(node)))),
    vscode.commands.registerCommand('gongjubao.showStashedChange', (row?: unknown) => (changesPage.stashes?.rowOf(row)?.kind === 'stash'
      // REQ-SHV-009: one key for both: on a stash row, its Show Diff.
      ? onStashRow((repository, sha) => stash.run('diff', repository, sha))(row) : onStashFile((node) => diffs.openDiff(stashedChange(node)))(row))),
    vscode.commands.registerCommand('gongjubao.showStashedVersion', onStashFile(async (node) => {
      await vscode.window.showTextDocument(RevisionFileSystem.uriFor(node.repository.root, stashedChange(node).right.rev, node.file.path), { preview: true });
    })),
    registerMenuCommand('gongjubao.createPatch', createPatchCommand(false)),
    vscode.commands.registerCommand('gongjubao.createPatchToClipboard', createPatchCommand(true)),
    // REQ-SHV-020, REQ-SHV-023 (`commitPatchCommand`): the Log's native menu runs them too.
    registerMenuCommand('gongjubao.saveCommitPatch', commitPatchCommand((...args) => stash.saveCommitPatch(...args))),
    registerMenuCommand('gongjubao.copyCommitPatch', commitPatchCommand((...args) => stash.copyCommitPatch(...args))),
    vscode.commands.registerCommand('gongjubao.applyPatch', () => stash.applyPatch(false)),
    vscode.commands.registerCommand('gongjubao.applyPatchFromClipboard', () => stash.applyPatch(true)),
    // REQ-CNF-010…018: the merge view.
    conflictLenses,
    // REQ-CNF-020: decorations and lenses on a conflicted file open in an ordinary editor.
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, conflictLenses),
    // REQ-CNF-032: `walk` from the Changes tree's Resolve Conflicts row: start at the first conflicted
    // file the merge view takes, passing over refused ones. Save and Stage goes on to the next file
    // however the view was opened (REQ-CNF-033).
    vscode.commands.registerCommand('gongjubao.openMergeEditor', (uri?: unknown, walk?: unknown) => {
      // REQ-CMT-090: from a Changes row's menu, that row's file.
      const row = rowIdOf(uri) !== null ? changesPage.rowOf(uri)?.entry : undefined;
      const target = row ? changesView.uriFor(row) : uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
      if (!target) return Promise.resolve();
      // REQ-GIT-031: ask which repository owns the file, never re-derive it. This did
      // derive it — `fsPath.startsWith(candidate.root)` and a slice — which is both the
      // shape that method's comment records getting wrong four times, and a prefix match
      // that claims a file in `/w/repo-notes` for `/w/repo` and then hands the merge view
      // `otes/…` as a repository-relative path.
      const located = manager.locate(target);
      if (!located) return Promise.resolve();
      return walk === 'walk' ? mergeEditor.startWalk(located.path, located.repository) : mergeEditor.open(located.path, located.repository);
    }),
    vscode.commands.registerCommand('gongjubao.resolveChunk',
      // `isResolution`, not `typeof 'string'`: a command takes arguments from anything that can
      // run it, and an unknown action reached `resolvedLines`, which has no case for it and threw.
      (uri?: unknown, start?: unknown, action?: unknown, version?: unknown) =>
        uri instanceof vscode.Uri && typeof start === 'number' && isResolution(action)
          ? resolveChunkInEditor(manager, uri, start, action, markerSizeOfUri, typeof version === 'number' ? version : undefined)
          : Promise.resolve(),
    ),
    // REQ-CNF-005: the specification's `Filter by conflicted file`.
    vscode.commands.registerCommand('gongjubao.filterByConflicted', () => {
      const on = changesView.toggleConflictsOnly();
      void vscode.window.setStatusBarMessage(
        on ? 'Showing conflicted files only.' : 'Showing all changes.', 3000,
      );
    }),
    // REQ-RWR-050…051: taking one commit apart, by file.
    registerPageCommand('gongjubao.extractSelectedChanges',
      async (page, commit?: unknown, ...paths: unknown[]) => {
        const files = paths.filter((p): p is string => typeof p === 'string');
        if (typeof commit !== 'string' || files.length === 0) {
          // Needs a commit *and* its files; from the palette there are neither.
          void safeWindow.showInformationMessage(vscode.l10n.t(
            'Select files in a commit\'s changed files in the Log, then run this from their menu.'));
          return;
        }
        await rewrite.extractSelectedChanges(commit, files, undefined, page);
      }),
    registerPageCommand('gongjubao.dropSelectedChanges',
      async (page, commit?: unknown, ...paths: unknown[]) => {
        const files = paths.filter((p): p is string => typeof p === 'string');
        if (typeof commit !== 'string' || files.length === 0) {
          // Needs a commit *and* its files; from the palette there are neither.
          void safeWindow.showInformationMessage(vscode.l10n.t(
            'Select files in a commit\'s changed files in the Log, then run this from their menu.'));
          return;
        }
        await rewrite.dropSelectedChanges(commit, files, undefined, page);
      }),
    // REQ-RWR-040…047: the editor, and git's own rebase behind it.
    registerPageCommand('gongjubao.interactiveRebase', async (page, commit?: unknown) => {
      const target = commitOrSelection(commit);
      if (target) await rewrite.interactiveRebase(target, undefined, page);
    }),
    // REQ-APL-001…033: the non-rewriting ways to apply somebody else's work.
    vscode.commands.registerCommand('gongjubao.merge', (branch?: unknown) =>
      apply.merge(typeof branch === 'string' ? branch : undefined, invokedOn(branch)),
    ),
    vscode.commands.registerCommand('gongjubao.rebase', (upstream?: unknown) =>
      apply.rebase(typeof upstream === 'string' ? upstream : undefined, invokedOn(upstream)),
    ),
    registerMenuCommand('gongjubao.cherryPick', (...commits: unknown[]) =>
      apply.cherryPick(commits.filter((commit): commit is string => typeof commit === 'string')),
    ),
    registerMenuCommand('gongjubao.revertCommit', (...commits: unknown[]) =>
      apply.revert(commits.filter((commit): commit is string => typeof commit === 'string')),
    ),
    vscode.commands.registerCommand('gongjubao.refreshWorktrees', () => worktrees.refresh()),
    // The row names its repository: with several, asking again could pick one whose
    // `git worktree remove` does not know the path.
    registerRowCommand('gongjubao.removeWorktree', (worktree?: unknown) =>
      worktree && typeof (worktree as WorktreeRow).path === 'string' ? management.removeWorktree(worktree as WorktreeRow,
        manager.all.find((repository) => repository.root === (worktree as WorktreeRow).root), worktreesTree.asks(worktree)) : Promise.resolve(),
    ),
    // REQ-BRN-069: a linked worktree's row; the row names its repository, as Delete's does.
    registerRowCommand('gongjubao.changeSparseFolders', (worktree?: unknown) => {
      const row = worktree as WorktreeRow | undefined;
      const repository = row && typeof row.path === 'string' ? manager.all.find((each) => each.root === row.root) : undefined;
      return repository ? worktreePage.change(repository, row!) : Promise.resolve();
    }),
    registerRowCommand('gongjubao.openWorktree', (worktree?: unknown) => {
      const path = (worktree as { path?: string } | undefined)?.path;
      return path
        ? vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(path), { forceNewWindow: true })
        : Promise.resolve();
    }),
    // REQ-CNF-035: the Changes header names its repository by root (Enter on it), or by its row (its Abort).
    vscode.commands.registerCommand('gongjubao.showOperationActions', (root?: unknown) =>
      showOperationActions(manager, apply, conflicts, output, typeof root === 'string' ? repositoryByRoot(root) ?? undefined : undefined, undefined, typeof root === 'string' ? changesPage : undefined)),
    vscode.commands.registerCommand('gongjubao.abortOperation', (row?: unknown) => {
      const node = rowIdOf(row) !== null ? changesPage.rowOf(row) : undefined;
      const repository = node?.kind === 'operation' ? manager.all.find((each) => each.workspacePath === node.path)
        : typeof row === 'string' ? repositoryByRoot(row) ?? undefined : undefined;
      return repository ? showOperationActions(manager, apply, conflicts, output, repository, 'abort', node ? changesPage : undefined) : Promise.resolve();
    }),
    // REQ-CMD-020: the specification's `Vcs.QuickListPopupAction`, whose point is that its contents
    // change with the repository's state rather than that it is a menu.
    vscode.commands.registerCommand('gongjubao.operationsPopup', () => operationsQuickList(manager)),
    // REQ-ARC-002: stand down, at workspace scope, for users who want one Git UI.
    vscode.commands.registerCommand('gongjubao.disableBuiltInGit', disableBuiltInGit),
  );

  // REQ-PERF-004: started here, awaited nowhere. Discovery and the first `git status` cost
  // 227 ms on the `medium` reference repository — more than the whole 200 ms activation
  // budget — and VS Code measures activation as the time until this function's promise
  // resolves. Every view is driven by `onDidChange` and renders empty until the first one
  // arrives, which is the deferral REQ-PERF-004 asks for rather than a trick to beat it.
  const ready = manager.initialise().then(() => {
    for (const repository of manager.all) {
      if (repository.state.shallow) output.warn(`${repository.root}: ${localise(shallowWarning('log'))}`);
    }
  });
  // An unawaited rejection would otherwise be an unhandled one. The manager reports its own
  // failures to the console; this is only here so a crash in the chain above is visible.
  ready.catch((error: unknown) => output.error(`Initial repository scan failed: ${String(error)}`));

  // REQ-ARC-041: the manifest declares "limited" trust. Mutating surfaces consult this
  // before running anything the repository configured.
  const activationMs = performance.now() - activationStarted;
  output.info(
    `GongJuBao activated in ${activationMs.toFixed(0)} ms — workspace trust: `
    + `${vscode.workspace.isTrusted ? 'trusted' : 'untrusted'}.`,
  );

  // REQ-TW-018. Not awaited: the arrangement is a courtesy, and activation is measured
  // against a 200 ms budget it must not spend opening a panel.
  void arrangeOnce(context, output);

  // REQ-TW-020: opening Commit opens Git. Every view of the pair, because
  // one of them being collapsed is not the container going away — see `linkContainers`.
  const treeSource = <T,>(viewId: string, tree: vscode.TreeView<T>) => ({
    viewId,
    visible: tree.visible,
    onDidChangeVisibility: (listener: (visible: boolean) => void) =>
      tree.onDidChangeVisibility((event) => listener(event.visible)),
  });
  context.subscriptions.push(linkContainers(output, [
    treeSource('gongjubao.repositories', repositoriesTree),
    { viewId: BranchesPage.viewId, visible: branchListTree.visible, onDidChangeVisibility: branchListTree.onDidChangeVisibility },
    { viewId: WorktreesPage.viewId, visible: worktreesTree.visible, onDidChangeVisibility: worktreesTree.onDidChangeVisibility },
    { viewId: ChangesPage.viewId, visible: changesPage.visible, onDidChangeVisibility: changesPage.onDidChangeVisibility },
    // REQ-HIS-032 made History a webview, so it reports its own visibility the way the graph
    // does rather than through a `TreeView`.
    { viewId: 'gongjubao.history', visible: history.visible, onDidChangeVisibility: history.onDidChangeVisibility },
    { viewId: MessageView.viewId, visible: messageView.visible, onDidChangeVisibility: messageView.onDidChangeVisibility },
    { viewId: 'gongjubao.graph', visible: graph.visible, onDidChangeVisibility: graph.onDidChangeVisibility },
  ]));

  // `scope` is exported for the same reason `graph` and `history` are: REQ-TW-021 is about
  // which repositories a surface reads, and no tier below 3 can set a tree's selection.
  return {
    repositories: manager, changes: changesView, changesPage, messageView, scalar, blameOfRevision: (root, path, source) => blameOfRevision(getExecutor(), root, path, source), graph, blame, history, scope: repositoryScope, worktrees, worktreesTree, repositoriesView, changeCount: changeCountView, branchList, branchListTree, comparisons, comparePage,
    createWorktree: (form, ask) => runCreate(getExecutor(), form, undefined, undefined, ask),
    sparseState: (path) => sparseState(getExecutor(), path),
    changeSparse: (form, ask) => runChange(getExecutor(), form, undefined, undefined, ask),
    // REQ-PERF-006's budget is stated with the index built, so a test measuring it has to be
    // able to wait for that rather than race it.
    index: indexer, fetcher, sideBySide, tokenTheme, tokens, companion, signatureTrust, threeWay, stagedFollow, firstRunFor: (state, version, host) => new FirstRun(state, { ...extensionInfo, version: version ?? extensionInfo.version, host }, keyLabels), quickDiff,
    keys: keyLabels, mergeEditor, rebaseEditor, switchPage, reviewMode,
    activationMs, ready, logUri: context.logUri,
    // What Dump Diagnostics writes, for tier 2.
    diagnostics,
    // IT-GIT-041 shortens the git deadline; undefined outside a test host.
    setGitDeadline: testDeadline(context.extensionMode === vscode.ExtensionMode.Test),
    reloadConflictMemory: context.extensionMode === vscode.ExtensionMode.Test ? () => conflicts.reloadForTest() : undefined,
    contextKeys: () => contextKeys.snapshot,
  };
}

/**
 * REQ-TW-002: a toggle, matching the specification's Alt+9 / Alt+0.
 *
 * VS Code has no "is this view focused" predicate, so focus is tracked by asking the
 * view itself: `focus` on an already-focused view is indistinguishable from opening it,
 * and the editor-focus fallback is what makes the second press feel like a toggle.
 */
let focusedContainer: string | undefined;

async function toggleContainer(viewId: string, containerCommand: string): Promise<void> {
  if (focusedContainer === viewId) {
    focusedContainer = undefined;
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    return;
  }
  focusedContainer = viewId;
  await vscode.commands.executeCommand(containerCommand);
}

/**
 * The in-progress indicator's click target (REQ-EDT-012, REQ-GIT-013).
 *
 * Offers exactly the actions git will accept for the state the repository is in;
 * `operationArgs` refuses to build a command for anything else, so a button that git
 * would reject cannot be rendered.
 */
/**
 * REQ-CMD-020: the one popup that lists what makes sense right now.
 *
 * The decision of *which* entries belong is in `core/commands/operations-popup`, because a
 * list that adapts is exactly the kind that quietly stops adapting, and the acceptance is
 * stated in terms of what is absent as much as what is present.
 */
async function operationsQuickList(manager: RepositoryManager): Promise<void> {
  const repository = manager.all.find((candidate) => candidate.state.operation !== 'none') ?? manager.all[0];
  if (!repository) {
    void safeWindow.showInformationMessage(vscode.l10n.t('No repository is open.'));
    return;
  }

  const { state } = repository;
  const entries = operationsPopup({
    operation: state.operation,
    dirty: state.status.entries.some((entry) => entry.unstaged !== 'ignored'),
    conflicted: conflictedEntries(state.status).length > 0,
    hasFile: vscode.window.activeTextEditor !== undefined,
    hasCommits: state.hasCommits,
    hasUpstream: state.upstream !== null,
  });

  if (entries.length === 0) {
    void safeWindow.showInformationMessage(vscode.l10n.t('There is nothing to do in this repository yet.'));
    return;
  }

  const picked = await vscode.window.showQuickPick(
    entries.map((entry) => ({ label: entry.label, command: entry.command })),
    { title: POPUP_TITLE, placeHolder: repository.identity.label },
  );
  if (picked) await vscode.commands.executeCommand(picked.command);
}

async function showOperationActions(
  manager: RepositoryManager, apply: ApplyOperations, conflicts: ConflictOperations, output: vscode.LogOutputChannel,
  /** REQ-CNF-035: the header's repository, and its Abort, which skips the list. */
  named?: Repository, preset?: 'abort',
  /** The Changes view when it was started there, which asks what Abort and Skip discard. */
  page?: Asking,
): Promise<void> {
  const repository = named && named.state.operation !== 'none' ? named : manager.all.find((candidate) => candidate.state.operation !== 'none');
  if (!repository) {
    void safeWindow.showInformationMessage(vscode.l10n.t('No operation is in progress.'));
    return;
  }

  const { operation } = repository.state;
  const descriptor = describeOperation(operation);
  const picked = preset !== undefined && descriptor.actions.includes(preset)
    ? { label: descriptor.labels[preset], action: preset }
    : await vscode.window.showQuickPick(
      descriptor.actions.map((action) => ({ label: descriptor.labels[action], action })),
      { title: vscode.l10n.t('{0} is mid-{1}', repository.identity.label, operation) },
    );
  if (!picked) return;
  // The one Continue there is, with its checks and messages.
  if (picked.action === 'continue') {
    await conflicts.continueOperation(repository);
    return;
  }
  // Abort and Skip throw away what is in the working tree and the index for the files the
  // operation touched, hand resolutions included, and an abort undoes the commits a sequence has
  // already made. Said first, with copies kept.
  if (picked.action !== 'abort' && conflicts.refusedForModify(repository)) return;
  let same: Awaited<ReturnType<typeof confirmDiscard>> = false;
  if ((picked.action === 'abort' || picked.action === 'skip')
    && !(same = await confirmDiscard(repository, operation, picked.action, descriptor.labels[picked.action], output, picked.action === 'abort' ? await conflicts.keptByAbort(repository) : [], page))) return;
  // What Stash and Continue set aside during this rebase is named once it is aborted, or ended by a Skip.
  const aborted = picked.action === 'abort' || picked.action === 'skip' ? conflicts.aborting(repository, picked.action) : async () => undefined;
  const git = getExecutor();
  // REQ-APL-012: a rebase that stopped part-way through several repositories offers to roll
  // the others back; anything else aborts as git does.
  if (operation === 'rebase' && picked.action === 'abort' && await apply.abortRebase(repository, page, () => same && same((args) => git.textOrNull(args, { cwd: repository.root })))) return aborted();

  const args = operationArgs(operation, picked.action);
  if (!args) return;

  // An Abort or Skip waits for the commands of ours before it, which can change what the question was about: compared once
  // more in its own slot. Not with a review page, which would hold the queue while a person reads.
  let changed = false;
  const result = same === false || git.asks(args) ? await git.run(args, { cwd: repository.root, intent: 'mutate' })
    : await git.runPlanned(repository.root, args.join(' '), async (read) => {
      changed = !(await same(read));
      return changed ? { exitCode: 0, commandLine: '', stderr: '', cancelled: false, durationMs: 0 } : { args };
    });
  if (changed) changedMeanwhile(descriptor.labels[picked.action]);
  else if (failed(result)) {
    void safeWindow.showErrorMessage(vscode.l10n.t('Could not run {0} in {1}: {2}.', descriptor.labels[picked.action], repository.identity.label, gitReason(result)));
  }
  await manager.rescan();
  await aborted();
}

/**
 * Before an Abort or Skip, say what it discards and keep a copy.
 *
 * - The files (`discardedBy`), each regular one saved once confirmed (`keepDiscarded`: a blob held by a ref).
 * - The commits, for an abort: a cherry-pick or revert sequence goes back to `sequencer/head`, so
 *   `<head>..HEAD` are undone; a rebase goes back to `orig-head`, and what it undoes is what it
 *   has replayed, `<onto>..HEAD` (`orig-head..HEAD` would name the base's own commits).
 * - Each of those files that exists must hold a commit's full id; garbage in it stops
 *   everything with an error, since git may then drop the pending picks unasked.
 *
 * False to stop, also when a copy cannot be made; else whether all is still as it was when asked, read with `read`.
 */
async function confirmDiscard(
  repository: Repository, operation: string, action: 'abort' | 'skip', label: string, output: vscode.LogOutputChannel,
  /** The Stash and Continue entries the abort leaves where they are. */
  stashed: readonly string[] = [],
  page?: Asking,
): Promise<false | ((read: PlannedRead) => Promise<boolean>)> {
  const git = getExecutor();
  const cwd = repository.root;
  const stateFile = (relative: string) => {
    const path = join(repository.gitDir, relative);
    // A file that is there and is not read is garbage in its place, and stops the abort.
    return existsSync(path) ? (nodeFileSystem.readFile(path) ?? '').trim() : undefined;
  };
  /**
   * The commit ids in a state file: undefined for no file, null for anything else than full ids
   * of commits, which is all git writes there and all it reads back (`main` is "corrupt" to it).
   */
  const commitsIn = async (relative: string): Promise<string[] | null | undefined> => {
    const named = stateFile(relative);
    if (named === undefined) return undefined;
    const ids = named.split('\n').map((line) => line.trim()).filter(Boolean);
    if (ids.length === 0) return null;
    for (const id of ids) {
      if (!/^[0-9a-f]{40,64}$/.test(id)
        || (await git.textOrNull(['rev-parse', '--verify', '-q', '--end-of-options', `${id}^{commit}`], { cwd })) === null) return null;
    }
    return ids;
  };
  const refuse = (relative: string): false => {
    void safeWindow.showErrorMessage(vscode.l10n.t(
      '{0} names no commit, so {1} was not run: git could lose the operation\'s pending commits. Check the file.', relative, label));
    return false;
  };

  // Read before all that the question says, for the comparison after its answer.
  const asked = await repositoryNow(git, cwd);
  let since: string | undefined;
  let back: string | undefined;
  if (action === 'abort') {
    const starts = operation === 'rebase'
      ? ['rebase-merge', 'rebase-apply'].flatMap((dir) => [`${dir}/orig-head`, `${dir}/onto`])
      : operation === 'cherry-pick' || operation === 'revert' ? ['sequencer/head'] : [];
    for (const relative of starts) {
      const ids = await commitsIn(relative);
      if (ids === null) return refuse(relative);
      if (ids !== undefined && (relative === 'sequencer/head' || relative.endsWith('/onto'))) since ??= ids[0];
      if (ids !== undefined && !relative.endsWith('/onto')) back ??= ids[0];
    }
  }
  const read = () => discardedBy(git, cwd, operation === 'rebase', back);
  const found = await read();
  if (found === null) {
    void safeWindow.showErrorMessage(vscode.l10n.t('Could not read what {0} would discard; nothing was done.', label));
    return false;
  }
  const { files, copied, uncopied } = found;
  const commits = since === undefined ? []
    : commitLines((await git.textOrNull(['log', '--format=%h%x00%s', '-z', '--end-of-options', `${since}..HEAD`, '--'], { cwd })) ?? '');
  const disk = diskNow(cwd, files);
  const same = async (read: PlannedRead) => diskNow(cwd, files) === disk && unchanged(asked, await repositoryNow({ textOrNull: (args) => read(args) }, cwd));
  if (files.length === 0 && commits.length === 0) return same;
  const parts = [
    ...(files.length > 0 ? [message('discard the changes to {0} {0,choice,1#file|2#files}: {1}', files.length, files.slice(0, 20).map(printable))] : []),
    ...(commits.length > 0 ? [message('undo {0} {0,choice,1#commit|2#commits} made since it started', commits.length)] : []),
  ];
  const says = localise(stashed.length > 0
    ? message('{0} will {1}. Your changes in the stash {2} stay there.', label, parts, [...stashed])
    : message('{0} will {1}.', label, parts));
  const copies = [
    copied.length > 0 ? vscode.l10n.t('A copy of each regular file on disk is kept in git\'s object store; the GongJuBao log names it.') : '',
    uncopied.length > 0 ? localise(message('No copy is kept of {0} (a link, a folder, or a name that is not UTF-8).', uncopied.slice(0, 20).map(printable))) : '',
  ].filter(Boolean).join('\n');
  const picked = await askEither(page, {
    repository: { git, root: cwd },
    message: says,
    page: { title: vscode.l10n.t('{0}?', label), text: [says, copies, commits.length > 0 ? vscode.l10n.t('These commits are undone:') : ''].filter(Boolean).join('\n\n') },
    list: commits, detail: copies, buttons: [label],
  });
  if (picked !== label) return false;
  // A file that came since would go without a word, and a Skip after the operation went on would drop another commit.
  const now = await read();
  const names = (each: typeof found) => JSON.stringify([[...each.files].sort(), [...each.twice].sort(), [...each.uncopied].sort()]);
  if (now === null || names(now) !== names(found) || !(await same((args) => git.textOrNull([...args], { cwd })))) {
    changedMeanwhile(label);
    return false;
  }
  // The kept copies, once the user has said go ahead, so a Cancel leaves no ref behind.
  const failedAt = await keepDiscarded(git, cwd, found, `Before ${label}`, output);
  if (failedAt !== null) {
    void safeWindow.showErrorMessage(vscode.l10n.t('Could not keep a copy of {0}; nothing was done.', failedAt));
    return false;
  }
  return same;
}

/**
 * REQ-CNF-020: resolve one block in the editor the user is already looking at.
 *
 * The edit goes through the workspace edit API rather than the filesystem, so it lands in the
 * open document as an undoable change — a conflict resolved by a lens should be undoable by
 * the same Ctrl+Z as any other edit.
 */
async function resolveChunkInEditor(manager: RepositoryManager, uri: vscode.Uri, start: number, action: Resolution, sizeAt: (uri: vscode.Uri) => Promise<number>, version?: number): Promise<void> {
  const located = manager.locate(uri);
  if (refuseWhenUntrusted('Resolve Conflict Block', undefined, located && { git: manager.git, root: located.root })) return;
  // The blocks at the file's conflict-marker-size, as the lens that offered this was drawn; read before the
  // version check, so the text parsed is the one checked.
  const size = await sizeAt(uri);
  // Opened after that wait: a document VS Code closed meanwhile keeps its old text and version.
  const document = await liveDocument(await documents.open(uri));
  // The lens was drawn for an earlier text, so its line may now start another block.
  if (version !== undefined && version !== document.version) {
    void safeWindow.showInformationMessage(vscode.l10n.t('The file changed after this action was offered. Use the action again.'));
    return;
  }
  const chunk = parseConflicts(document.getText(), size).find((candidate) => candidate.start === start);
  if (!chunk) return;

  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    uri,
    new vscode.Range(chunk.start, 0, chunk.end + 1, 0),
    `${resolvedLines(chunk, action).join('\n')}\n`,
  );
  await vscode.workspace.applyEdit(edit);
}

/** REQ-ARC-002: `git.enabled` has resource scope, so this is legal per workspace. */
async function disableBuiltInGit(): Promise<void> {
  if (refuseWhenUntrusted('Changing a workspace setting')) return;
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    void safeWindow.showWarningMessage(vscode.l10n.t('Open a folder before disabling the built-in Git extension.'));
    return;
  }
  await vscode.workspace
    .getConfiguration('git', folder.uri)
    .update('enabled', false, vscode.ConfigurationTarget.WorkspaceFolder);
  void safeWindow.showInformationMessage(
    vscode.l10n.t('The built-in Git extension is disabled for this workspace. Reload the window for it to take effect.'),
  );
}

export function deactivate(): Promise<void> {
  // A git still running would otherwise outlive the host in its own process group, and
  // so would an askpass it opened, which the grace's SIGKILL ends.
  const stopped = executor?.dispose() ?? Promise.resolve();
  executor = undefined;
  repositories = undefined;
  return stopped;
}

/**
 * REQ-HIS-028: the repository a commit belongs to, asked of git rather than guessed.
 *
 * Commands that take a commit and a path came from the Log, the History view or a menu, and
 * several took `manager.all[0]` — which in a workspace with more than one repository opened
 * the file from the wrong one or failed with "nonexistent file". `preferred` is tried first
 * (the Log's repository, when the caller knows it), then every repository in turn.
 */
async function repositoryOfCommit(
  manager: RepositoryManager,
  hash: string,
  preferred?: string,
): Promise<Repository | undefined> {
  if (!isCommitHash(hash)) return undefined;
  const ordered = [...manager.all].sort((a, b) => Number(b.root === preferred) - Number(a.root === preferred));
  if (ordered.length === 1) return ordered[0];
  for (const repository of ordered) {
    const found = await manager.git.run(['cat-file', '-e', `${hash}^{commit}`], { cwd: repository.root });
    if (found.exitCode === 0) return repository;
  }
  return undefined;
}
