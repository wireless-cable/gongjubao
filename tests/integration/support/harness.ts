import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { REFRESH_DEBOUNCE } from '../../../src/core/repository/debounce';
import type { Comparisons } from '../../../src/compare/comparisons';
import type { ComparePage } from '../../../src/compare/compare-page';
import type { ToQuestion } from '../../../src/core/question';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';
import { mustUseUpcomingGit } from './upcoming-git';

/**
 * What tier 2 needs from a running Extension Development Host.
 *
 * The extension is driven through the objects the views themselves use — reaching past
 * them would test a path no user can take — and every outcome is read back out of git
 * (REQ-TST-022), never out of the extension's own model.
 */

/**
 * REQ-DIF-070: tier 2 compares in VS Code's own diff editor unless a test asks otherwise.
 *
 * The side-by-side view is the product's default, and the suites written before
 * it read comparisons back as `vscode.diff` tabs — which is the `native` setting's behaviour, the
 * fallback the requirement keeps, so they go on testing that. The side-by-side tests set
 * `side-by-side` themselves (`withSideBySideStyle`) and the default value is a unit test's. A root hook,
 * registered once because this module is loaded once, by every suite that imports it.
 */
before(async () => {
  await clearUserSettings();
  await vscode.workspace.getConfiguration('gongjubao.diff').update('viewer', 'native', vscode.ConfigurationTarget.Global);
});

/**
 * Every run starts from the extension's defaults in the user settings. They live in the label's
 * `--user-data-dir`, which outlives the run. A run killed mid-test (for example OOM-killed)
 * skips the test's `finally` and leaves what it set there. A rerun with a left
 * `gongjubao.reviewMode: "some"` has every reviewed command wait on a review page nobody answers:
 * each 60 s, with "git exited 130". Each value is dropped through VS Code, so the host
 * reads the change, and before any suite runs.
 *
 * Every key of the file, not only this extension's. A `git.enabled: false`
 * left by a run killed inside IT-DIF-104's "with the built-in Git off" test brings the built-in Git extension up
 * off with no commands registered: IT-DIF-104 finds no `git.openMergeEditor`. Turned back on, it registers them
 * while it starts, so that is waited for too.
 */
async function clearUserSettings(): Promise<void> {
  const extension = vscode.extensions.getExtension<GongJuBaoApi>(EXTENSION_ID);
  if (!extension) throw new Error(`${EXTENSION_ID} is not installed in the host`);
  // `<user-data>/logs/<session>/window1/exthost/<extension>` (measured, VS Code 1.147.0).
  const file = join((await extension.activate()).logUri.fsPath, '..', '..', '..', '..', '..', 'User', 'settings.json');
  if (!existsSync(dirname(file))) throw new Error(`no user settings folder at ${dirname(file)}: has VS Code's log layout changed?`);
  if (!existsSync(file)) return;
  const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  for (const [key, value] of Object.entries(saved)) {
    const language = /^\[(.+)\]$/.exec(key)?.[1];
    if (language === undefined) await vscode.workspace.getConfiguration().update(key, undefined, vscode.ConfigurationTarget.Global);
    else for (const inner of Object.keys(value as object)) {
      await vscode.workspace.getConfiguration(undefined, { languageId: language }).update(inner, undefined, vscode.ConfigurationTarget.Global, true);
    }
  }
  if ('git.enabled' in saved) {
    await waitFor(async () => (await vscode.commands.getCommands(true)).includes('git.openMergeEditor'), 'the built-in Git extension\'s commands, git.enabled cleared');
  }
}

/** Run `body` while the extension reads the workspace as untrusted: the runner forces trust (IT-TST-020). */
export async function whileUntrusted<T>(body: () => Promise<T>): Promise<T> {
  const own = Object.getOwnPropertyDescriptor(vscode.workspace, 'isTrusted');
  if (!own?.configurable) throw new Error('the API does not let a test answer for isTrusted');
  Object.defineProperty(vscode.workspace, 'isTrusted', { configurable: true, enumerable: true, get: () => false });
  try {
    return await body();
  } finally {
    Object.defineProperty(vscode.workspace, 'isTrusted', own);
  }
}

/** Run `body` with the side-by-side viewer on, as a user who never touched the setting has it. */
export async function withSideBySideStyle<T>(body: () => Promise<T>): Promise<T> {
  const config = vscode.workspace.getConfiguration('gongjubao.diff');
  await config.update('viewer', 'side-by-side', vscode.ConfigurationTarget.Global);
  try {
    return await body();
  } finally {
    await config.update('viewer', 'native', vscode.ConfigurationTarget.Global);
  }
}

/**
 * Runs `body` with VS Code's save participants on, as a user sets them in settings.json: `[plaintext]`
 * `editor.formatOnSave` (a language override), `files.trimTrailingWhitespace` and `files.insertFinalNewline`, with a
 * plaintext formatter that removes the blanks at the start of each line, or `format` in its place (one that throws, or one that holds the save).
 */
export async function withSaveParticipants<T>(body: () => Promise<T>, format: (text: string) => string | Promise<string> = (text) => text.replace(/^[ \t]+/gm, '')): Promise<T> {
  const provider = vscode.languages.registerDocumentFormattingEditProvider({ language: 'plaintext' }, {
    provideDocumentFormattingEdits: async (document) => [vscode.TextEdit.replace(new vscode.Range(0, 0, document.lineCount, 0), await format(document.getText()))],
  });
  const editor = vscode.workspace.getConfiguration('editor', { languageId: 'plaintext' });
  const files = vscode.workspace.getConfiguration('files');
  await editor.update('formatOnSave', true, vscode.ConfigurationTarget.Global, true);
  await files.update('trimTrailingWhitespace', true, vscode.ConfigurationTarget.Global);
  await files.update('insertFinalNewline', true, vscode.ConfigurationTarget.Global);
  try {
    return await body();
  } finally {
    await editor.update('formatOnSave', undefined, vscode.ConfigurationTarget.Global, true);
    await files.update('trimTrailingWhitespace', undefined, vscode.ConfigurationTarget.Global);
    await files.update('insertFinalNewline', undefined, vscode.ConfigurationTarget.Global);
    provider.dispose();
  }
}

/**
 * Run `body` with `values` in the workspace's `.vscode/settings.json`, as a user's file holds them, also
 * keys the manifest no longer declares (which `update` cannot write). Waits until VS Code reads each value back, which
 * is the control that the file was read; restores the file after. Through VS Code's file service, as
 * `scalar.test.ts` writes too: a node:fs write waits for the disk watcher, 8 to 30 s. The restore deletes the file, never
 * the `.vscode` folder, and `reset` keeps the folder too: with the folder deleted and made again, VS Code under load
 * missed the next file and never read it (IT-SYN-002 on Insiders; with 96 busy processes, 6 of 184 writes
 * in a loop not read, on 1.149 and 1.150-insider alike).
 */
export async function withWorkspaceSettings<T>(values: Record<string, unknown>, body: () => Promise<T>): Promise<T> {
  const folder = vscode.Uri.file(join(root(), '.vscode'));
  const file = vscode.Uri.joinPath(folder, 'settings.json');
  const before = existsSync(file.fsPath) ? readFileSync(file.fsPath) : undefined;
  const held = (key: string) => JSON.stringify(vscode.workspace.getConfiguration().inspect(key)?.workspaceValue);
  const was = Object.fromEntries(Object.keys(values).map((key) => [key, held(key)]));
  await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(JSON.stringify(values)));
  try {
    await waitFor(() => Object.entries(values).every(([key, value]) => held(key) === JSON.stringify(value)),
      `the workspace settings file read: ${JSON.stringify(values)}`);
    return await body();
  } finally {
    if (before !== undefined) await vscode.workspace.fs.writeFile(file, before);
    else await vscode.workspace.fs.delete(file);
    await waitFor(() => Object.keys(values).every((key) => held(key) === was[key]), 'the workspace settings file restored');
  }
}

/** The shape `activate` returns, declared structurally so tier 2 imports no `src/`. */
export interface ChangeRow {
  kind: 'section' | 'directory' | 'file' | 'action' | 'operation' | 'repository';
  id: string;
  label: string;
  path: string;
  section: 'conflicts' | 'staged' | 'unstaged' | 'unversioned' | 'ignored' | 'compared';
  children: ChangeRow[];
  entry?: { path: string; status: string; side: string; repository: string; partial?: string; submodule?: object };
}

/** What the Changes page is sent (REQ-CMT-090), declared structurally like `ChangeRow`. */
export interface PageMessage {
  type: 'rows';
  rows: Array<{ id: string; level: number; label: string; viewItem: string; kind: string; icon: string | null; mark: string | null; staged: boolean; divider: boolean;
    name: string; expanded: boolean | null; partial: boolean; tooltip: string }>;
  /** The row actions by `viewItem` (once a message, not on every row). */
  actions: Record<string, Array<{ command: string; icon?: string; title?: string }>>;
  empty: { text: string; links: Array<{ label: string; command: string }> } | null;
  /** REQ-TW-033: the filter in words, or null. */
  filtered: string | null;
}

/**
 * The log view, as much of it as the budgets stated against `large` need.
 *
 * `receive` is the webview's half of the protocol: scrolling and filtering reach the
 * extension as one of these messages, and a test outside the frame cannot post one.
 */
export interface GraphSurface {
  /** How long the Log's parked stream lives unread; a test shortens it. */
  streamIdleMs: number;
  /** Off, every page comes from `--skip`. */
  streaming: boolean;
  /** REQ-GIT-005: the view header's warning, or undefined when there is none. */
  readonly notice: string | undefined;
  /** Whether the Log's view is on screen; hidden, a ref event runs no git. */
  readonly visible: boolean;
  /** REQ-PERF-001: view resolution to the first page of rows posted. */
  readonly firstPaintMs: number | undefined;
  /** Rows sent so far, across every page — how a test knows a scroll has reached the end. */
  readonly loaded: number;
  /**
   * Rows actually on screen, which is not `loaded` once a signature filter is on (REQ-LOG-118).
   *
   * git has no signature predicate, so that one filter is applied to a page after it arrives:
   * `loaded` counts what git returned and remains the paging cursor, `shown` counts what
   * survived. A test asking whether a filter did anything wants this one.
   */
  readonly shown: number;
  receive(message: { readonly kind: string } & Record<string, unknown>): Promise<void>;
  /** REQ-TW-021: reload, which is where the log decides whose history it is showing. */
  refresh(): Promise<void>;
  /**
   * REQ-PERF-011: what the log does about a commit-graph after a page of a given duration.
   *
   * Given the duration rather than waiting for one: a test cannot make `git log` take five
   * seconds on demand, and one that waited for a page that did would be measuring the machine.
   */
  considerCommitGraph(repository: { root: string }, pageMs: number): Promise<void>;
  /** REQ-PERF-001: reload the visible page, which is the work the budget is about. */
  reload(): Promise<void>;
  /**
   * REQ-ARC-033, REQ-LOG-119: resolve the view against a stub, which is the only way a test
   * can see what the extension *posts* rather than what it holds.
   */
  resolveWebviewView(view: unknown): void;
  /** The commit the Log has selected (REQ-LOG-080's reveal). */
  readonly selectedHash: string | null;
  /** REQ-LOG-115: the webview's `requestSignatures`, resolving once every lookup has answered. */
  lookUpSignatures(hashes: readonly unknown[]): Promise<void>;
}

/** REQ-TW-021, REQ-LOG-106: the one answer to "which repositories are we looking at". */
export interface ScopeSurface {
  set(scope: { kind: 'all' } | { kind: 'repositories'; roots: readonly string[] }): void;
  readonly current: { kind: 'all' } | { kind: 'repositories'; roots: readonly string[] };
  clear(): void;
}

/**
 * Blame, as much of it as REQ-PERF-007 needs.
 *
 * `annotate` rather than the `gongjubao.annotate` command, because
 * `registerTextEditorCommand` resolves when its edit applies and not when the handler's
 * promise does — timing the command would time an empty edit.
 */
export interface BlameSurface {
  annotate(
    editor: vscode.TextEditor,
    revision?: string,
    /** REQ-PERF-007: blame is cancellable throughout, and a test has to be able to try. */
    token?: vscode.CancellationToken,
  ): Promise<void>;
  /** The commit a line is attributed to, or `null` — the control that blame really landed. */
  commitAt(uri: vscode.Uri, line: number): string | null;
  /**
   * REQ-BLM-020: whether annotations are showing.
   *
   * The same answer the `gongjubao.blameVisible` context key is published from, which is
   * what decides whether the line-number menu offers *Blame* or *Hide Blame* — so a
   * test of the toggle reads the thing the menu reads.
   */
  isAnnotated(uri: vscode.Uri): boolean;
  /** REQ-GIT-005: whether the shallow-clone warning is in the status bar. */
  readonly shallowWarningShown: boolean;
  /** REQ-BLM-027: which documents have annotations **drawn**, which no VS Code API exposes. */
  readonly drawnDocuments: string[];
  /** The toggle's off half, driven directly so a test need not go through the command. */
  clear(uri: vscode.Uri): void;
  /**
   * REQ-BLM-029: whether this extension has drawn on *that editor*.
   *
   * A decoration belongs to an editor instance, not to a document, and no VS Code API reports
   * what is decorating one — so this is the only way a test can tell an annotated document
   * whose editor carries nothing from one whose editor does.
   */
  decorates(editor: vscode.TextEditor): boolean;
  /** The hover text handed to one line of an editor, if it carries one. */
  hoverText(editor: vscode.TextEditor, line: number): string | undefined;
  /** The lines whose blame hover is attached now. */
  hoveredLines(editor: vscode.TextEditor): readonly number[];
}

/**
 * The History view, as much of it as REQ-HIS-030 needs.
 *
 * `getChildren()` is the tree's own contract, so the rows a test reads are the rows a user
 * sees — which is the point: "did the history re-target" cannot be answered by checking
 * that a command returned.
 */
export interface HistorySurface {
  /**
   * The rows a user sees. REQ-HIS-032 made this view a webview, so `getChildren` is gone and
   * the rows are read from the view's own model — which is what a tier-2 test could observe
   * of a tree anyway, and is now the only thing it can observe at all.
   */
  rows(): ReadonlyArray<{ hash: string; subject: string; terminal?: boolean; ignored?: boolean }>;
  /** REQ-HIS-032: which revision's diff is open, at most one. */
  readonly openRevision: string | null;
  /** The webview's half of the protocol, so a test can activate a row without a DOM. */
  receive(message: { readonly kind: string } & Record<string, unknown>): Promise<void>;
  show(uri: unknown, options?: { until?: string }): Promise<void>;
  /** REQ-HIS-022, REQ-HIS-023: the tabs, so a test can read which file each one points at. */
  readonly tabState: {
    readonly tabs: ReadonlyArray<{ readonly kind: string; readonly path: string | null }>;
    readonly active: number;
  };
  selectTab(index: number): Promise<void>;
  /** The view's own visibility hook — a tier-2 host never shows the view for real. */
  setVisible(visible: boolean): void;
  /**
   * REQ-ARC-033: the webview is torn down while hidden and resolved again when it returns.
   * A test drives that with a stub view, which is the only way to see what gets posted.
   */
  resolveWebviewView(view: unknown): void;
}

/** REQ-BRN-060: the Worktrees view's tree, as VS Code asks it. */
export interface WorktreesSurface {
  refresh(): Promise<void>;
  readonly onDidChangeTreeData: vscode.Event<void>;
  getChildren(element?: unknown): unknown[];
  getTreeItem(element: unknown): { label?: unknown; description?: unknown };
}

export interface GongJuBaoApi {
  /** REQ-DIF-114: the Compare view's comparisons, and its page (`posted` what it was sent). */
  comparisons: Comparisons;
  comparePage: ComparePage;
  worktrees: WorktreesSurface;
  /** REQ-LOG-106: the Worktrees tree; `reveal(row, { select: true })` selects as a click does. */
  worktreesTree: { readonly selection: readonly unknown[]; reveal(element: unknown, options: { select: boolean; focus: boolean }): Thenable<void> };
  /** REQ-BRN-080…083: the Branches view's rows, its server listing, and its tree (`reveal` selects as a click does). */
  branchList: {
    getChildren(element?: unknown): unknown[];
    getTreeItem(row: unknown): vscode.TreeItem;
    refresh(): Promise<void>;
    askServer(root: string, remote: string): Promise<void>;
    readonly asking: Promise<void>;
    /** REQ-BRN-085: *gone* as a FileDecoration on a row's `resourceUri`. */
    provideFileDecoration(uri: vscode.Uri): vscode.ProviderResult<vscode.FileDecoration>;
  };
  /** A page now; `receive` is what the page sends (a click's choice), `posted` what it was sent. */
  branchListTree: {
    readonly selection: readonly unknown[]; reveal(element: unknown, options: { select?: boolean; focus?: boolean; expand?: boolean }): Thenable<void>;
    receive(message: { type: 'select'; ids: string[]; focus: string | null } | { type: 'ready' }): Promise<void>;
    readonly posted: readonly { rows: readonly { id: string; label: string; choosable: boolean }[]; mode: string; selected?: string[]; filtered: string | null }[];
    /** IT-PERF-116: a stub page, to count what one show posts. */
    resolveWebviewView(view: vscode.WebviewView): void;
  };
  /** REQ-TW-013: the Repositories view's rows, after its search. */
  repositoriesView: { getChildren(): unknown[]; getTreeItem(row: unknown): vscode.TreeItem; search(): Promise<void>; filtered(): string | null };
  /** REQ-CMT-100: the view whose badge is the activity bar's count of changes. */
  changeCount: { badge: { value: number; tooltip: string } | undefined };
  /** REQ-GIT-060/061: Scalar; `detect` again once a test has isolated the environment. */
  scalar: {
    readonly available: boolean;
    mark(root: string): 'registered' | 'unregistered' | undefined;
    detect(candidates?: string[]): Promise<void>;
    read(): Promise<void>;
    /** The git `scalar` is looked for beside. */
    readonly gitPath: string;
  };
  /** REQ-PERF-004: how long `activate` took, as the extension itself measured it. */
  activationMs: number;
  /** REQ-TEL-005: the directory VS Code writes this extension's logs to. */
  logUri: vscode.Uri;
  /** Whether the gutter's own SourceControl is registered, and the provider it carries. */
  quickDiff: { readonly active: boolean; provideOriginalResource(uri: vscode.Uri): vscode.Uri | undefined };
  graph: GraphSurface;
  scope: ScopeSurface;
  /**
   * REQ-PERF-006: the budget is stated with the index built, so a test must be able to wait.
   * REQ-PERF-008 needs the opposite — a build that is actually walking — which is what
   * `discard` and `build` are for; see `CommitIndexer.discard`.
   */
  index: {
    /** REQ-LOG-101: where the indexes live, so a test can take the directory away. */
    readonly directory: { readonly fsPath: string };
    isBuilt(repository: { root: string }): Promise<boolean>;
    discard(repository: { root: string }): Promise<void>;
    build(repository: { root: string }): Promise<void>;
  };
  /** The snapshot Dump Diagnostics writes. */
  diagnostics(): Record<string, unknown>;
  /** Shortens the git deadline (undefined restores 30 s); only a test host has it. */
  setGitDeadline?: (ms?: number) => void;
  /** The kept-entry store made again, as a window reload makes it. */
  reloadConflictMemory?: () => void;
  /** The context keys as last published. */
  contextKeys(): Record<string, unknown>;
  blame: BlameSurface;
  history: HistorySurface;
  /** One automatic-fetch period (`Fetcher.tick`), without waiting for its clock. */
  fetcher: { tick(deadlineMs?: number): Promise<void> };
  /** REQ-DIF-070…073: the side-by-side comparison; `receive` is its page's half of the protocol. */
  sideBySide: {
    /** A `requestTokens` resolves with the colour answer posted for it, undefined when none was (the page asks too, so there is no "last answer" to read). */
    receive(message: Record<string, unknown>): Promise<{ pane: 0 | 1; answer: { colorMap: readonly string[]; lines: readonly { line: number; spans: readonly number[] }[] } } | undefined>;
    readonly texts: readonly string[];
    /** The number of the texts last sent to the page, which its save names; `refresh` sends them again. */
    readonly revision: number;
    refresh(): Promise<void>;
    /** How a save opens the file's document; a test replaces `open`. */
    readonly documents: { open(uri: vscode.Uri): Thenable<vscode.TextDocument>; apply(edit: vscode.WorkspaceEdit): Thenable<boolean> };
    /** The comparison on screen. */
    readonly shownGeneration: number;
    /** The working-tree line the page was told to open at (Show Diff for This Change). */
    readonly shownLine: number | undefined;
    /** REQ-DIF-128: the data last given to the page. */
    readonly shownData: import('../../../src/core/diff/two-way').TwoWayData | undefined;
    /** REQ-DIF-107: what the tab is told about word wrap; a test wraps it to see each post. */
    postWrap(wrap: { mode: string; column: number }): void;
    /** The last write of the boxes a new comparison did not wait for. */
    readonly staging: Promise<void> | undefined;
    /** Comparisons waiting for a write of their file, and the index the boxes were last drawn from. */
    readonly waiting: number;
    readonly stageIndex: string | undefined;
    /** Read both sides again and redraw. */
    refresh(): Promise<void>;
    /** The write guard's state now, as the page's controls follow it. */
    readonly guard: { readonly state: { label: string | null; reason: string | null } };
    /** Each busy state posted to the page, in order. */
    readonly busyPosts: readonly { label: string | null; reason: string | null; tree?: boolean; refused?: true }[];
    /** Where the next tab opens, without taking the focus (`SideBySideDiff.placement`). */
    placement: vscode.ViewColumn | undefined;
    /** The file the tab is about while it is the active editor (its panel `active`); undefined otherwise. */
    readonly activeFile: vscode.Uri | undefined;
    /** Two revisions of a repository's file in the tab (REQ-DIF-121's cases: two commits, a deleted working file). */
    show(comparison: { repositoryRoot: string; path: string; leftPath: string; left: { kind: string; rev?: string }; right: { kind: string; rev?: string } }): Promise<boolean>;
  };
  /** REQ-DIF-058: a document's syntax colours by range. */
  tokens: {
    tokens(document: vscode.TextDocument, version: number, from: unknown, to: unknown): Promise<{
      theme: string; colorMap: readonly string[]; from: number; to: number; partial: boolean;
      lines: readonly { line: number; spans: readonly number[] }[];
    } | null>;
  };
  /** REQ-SET-020: the welcome page, against a state store of the test's own; `receive` is the page's half. */
  /** REQ-SET-040: the review mode's status-bar item; its text, null while hidden. */
  readonly reviewMode: { readonly statusText: string | null };
  firstRunFor(state: vscode.Memento, version?: string, host?: string): {
    ask(): Promise<boolean>;
    open(): Promise<void>;
    receive(message: Record<string, unknown>): Promise<void>;
    readonly shown: {
      values: Record<string, unknown>;
      shortcuts: readonly { key: string; ours: string; other: string }[];
      offered: readonly { key: string; command: string; takenBy: readonly string[] }[];
      openOnUpdate: boolean;
      rows: readonly { key: string; group: string; title: string; description: string; kind: string; nullable: boolean; scope: string; choices: readonly { value: string; label: string }[] | null }[];
      tabs: readonly string[];
      places: Readonly<Record<string, Readonly<Record<string, { value: unknown; modified: boolean; blocked: string | null; effective: { value: unknown; from: string } | null; alsoSet: readonly string[] }>>>>;
      marks: { from: string; to: string; added: readonly string[]; changed: Readonly<Record<string, readonly [unknown, unknown]>> } | null;
      reason: string;
    } | undefined;
  };
  /** REQ-DIF-092: the three-column view's texts, and the follower a test waits on. */
  threeWay: {
    readonly texts: readonly string[];
    show(path: string, versions: { ours: string | null; base: string | null; theirs: string | null },
      labels?: Record<string, string>, options?: { root?: string }): Promise<void>;
    /** The page's half of the protocol (a `requestTokens` resolves with the colour answer posted for it), and its generation. */
    receive(message: Record<string, unknown>): Promise<{ pane: number; answer: { lines: readonly { line: number; spans: readonly number[] }[] } } | void>;
    readonly shownGeneration: number;
  };
  stagedFollow: { settled(): Promise<void> };
  /** REQ-DIF-055: the keys a view's tooltip names, and the bindings that take the same key. */
  keys: {
    label(command: string): string | undefined;
    userFile(): string;
    defaults(): Promise<readonly { key: string; command: string }[]>;
    remember(state: vscode.Memento, conflicts: readonly unknown[]): Promise<void>;
    announce(state: vscode.Memento): Promise<void>;
    conflicts(): Promise<{ ours: { key: string; command: string; when?: string }; other: { key: string; command: string; when?: string } }[]>;
  };
  /** REQ-CNF-042: the merge view's page half of the protocol. */
  mergeEditor: {
    receive(message: Record<string, unknown>): Promise<void>;
    /** What the page was given (stages, sides, headings, labels). */
    lastData: import('../../../src/core/conflicts/merge-page').MergePageData | undefined;
    /** Each busy state posted to the page, in order, and the `--continue` after the last file. */
    readonly busyPosts: readonly { label: string | null; reason: string | null; tree?: boolean; refused?: true }[];
    readonly continuing: Promise<unknown> | undefined;
  };
  /** The rebase editor; a test replaces `edit` to hand back a plan. */
  rebaseEditor: {
    edit(rows: readonly import('../../../src/core/rewrite/todo').TodoRow[], base: string): Promise<{ todo: string; messages: readonly (readonly [string, string])[] } | undefined>;
  };
  /** REQ-BRN-025: the switch page; a test replaces `open` to answer the page in its place. */
  switchPage: {
    open(input: import('../../../src/branches/switch-page').SwitchPageInput): Promise<import('../../../src/branches/switch-page').SwitchPageAnswer>;
  };
  /** Resolves once the first discovery and status refresh have landed. */
  ready: Promise<void>;
  repositories: {
    /** A refresh is scheduled or running (a watcher's debounced one, a status, a rescan timer). */
    readonly refreshing: boolean;
    /**
     * REQ-TW-014: every git invocation, so a test can assert one did *not* happen.
     *
     * `GitConsole` already subscribes to this for REQ-TW-010; a spawned process is the only
     * honest evidence for "the view stopped asking git".
     */
    git: {
      /**
       * The record carries what the **Git console shows** — the argument list, the exit code,
       * how long it took and what git said on stderr — and the extra three are declared here
       * for `IT-TEL-005`. REQ-TEL-005 requires errors to surface locally, and "locally" means
       * this record and nothing else, so a test of it has to be able to see a failure rather
       * than only that a command happened.
       */
      observe(observer: (record: {
        args: readonly string[];
        cwd: string;
        exitCode: number;
        durationMs: number;
        stderr: string;
      }) => void): { dispose(): void };
      /**
       * Declared, not added: `repositories.git` **is** the executor, so this has always been
       * reachable and the surface simply did not say so. `IT-TEL-005` needs a command that
       * fails, and there is no user action whose only effect is to fail.
       */
      run(args: readonly string[], options: { cwd: string; intent?: 'read' | 'mutate'; onStdout?: (chunk: string) => void | Promise<void> }): Promise<{ exitCode: number; stderr: string; cancelled: boolean }>;
      /** IT-ARC-022: the git it runs, and its output as text. */
      readonly path: string;
      text(args: readonly string[], options: { cwd: string }): Promise<string>;
    };
    all: ReadonlyArray<{
      root: string;
      /** REQ-TW-021: what a scope names — the folder-relative path, not the absolute root. */
      workspacePath: string;
      /** What the row says while `git status` has not answered. */
      stalled?: string;
      /** `worktrees` is REQ-TW-014's fingerprint — see `RepositoryState`. */
      state: {
        behind: number;
        ahead: number;
        worktrees: readonly string[];
        /**
         * REQ-PERF-013: the four facts that used to be four git processes of their own, and
         * now come out of the one `git status --porcelain=v2 --branch` beside them.
         */
        branch: string | null;
        hasCommits: boolean;
        detached: boolean;
        shallow: boolean;
        /** What git reported last, which the rows of Changes can be ahead of. */
        status: { entries: readonly { path: string; staged: string; unstaged: string }[] };
      };
    }>;
    rescan(): Promise<void>;
    onDidChangeScanning(listener: (scanning: boolean) => void): { dispose(): void };
    /**
     * REQ-GIT-031: the one place a `Uri` is turned into "which repository, and what path".
     *
     * Declared here because the requirement's rule is that no surface may re-derive it, so a
     * test of the rule has to be able to ask the thing every surface is told to ask.
     */
    locate(uri: vscode.Uri): { root: string; path: string } | undefined;
    /**
     * REQ-HIS-033: refresh one repository, for an action this extension has just taken.
     *
     * Distinct from `rescan`, which re-discovers the workspace first — and from the
     * working-tree watcher, which is debounced. Neither is right for the moment a user is
     * looking at the result of something they did.
     */
    refresh(root: string): Promise<void>;
    onDidChange: vscode.Event<unknown>;
  };
  changes: {
    getChildren(node?: ChangeRow): ChangeRow[];
    getTreeItem(node: ChangeRow): vscode.TreeItem;
    onDidChangeCheckbox(items: Array<[ChangeRow, vscode.TreeItemCheckboxState]>): Promise<void>;
    /** REQ-CMT-092: the page's box: ✓, – or empty; null where a row has none. */
    markOf(node: ChangeRow): 'checked' | 'mixed' | 'unchecked' | null;
    /** The tree's own change event: a test reads the rows at every redraw, not on a timer. */
    readonly onDidChangeTreeData: vscode.Event<unknown>;
    /** REQ-CMT-106: the file filter's text; null closes it. */
    setPathFilter(text: string | null): void;
  };
  /** REQ-CMT-090: the Changes view's webview page over `changes`; tier 2 drives it by its messages. */
  changesPage: {
    receive(message: { type: string; [key: string]: unknown }): Promise<void>;
    readonly posted: readonly PageMessage[];
    rowsOf(node?: unknown, selected?: unknown, byPath?: boolean): ChangeRow[];
    readonly selection: readonly ChangeRow[];
    /** REQ-NTF-021: whether a confirmation is asked over the page, and the one last asked. */
    readonly canAsk: boolean;
    readonly question: ToQuestion | undefined;
  };
}

export const EXTENSION_ID = 'wireless-cable.gongjubao';

/** The workspace folder the `default` configuration opened — a real repository. */
/**
 * Skip this case, or from a hook its suite, saying why: the reason goes beside the pending case in
 * the test report (`tools/mocha-results.cjs`). The only way a tier 2 suite skips (UT-TST-062b).
 */
export function skipBecause(context: Mocha.Context, reason: string): never {
  // A hook's skip pends its suite's cases, so the reason goes on the suite.
  const runnable = context.runnable() as unknown as { type?: string; parent?: object; skipReason?: string };
  (runnable.type === 'hook' ? runnable.parent as { skipReason?: string } : runnable).skipReason = reason;
  context.skip();
}

export function root(): string {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) throw new Error('no workspace folder; the runner did not open the scratch repository');
  return folder.uri.fsPath;
}

/** REQ-TST-022: outcomes are read from git, with the fixture's pinned environment. */
export function git(...args: string[]): string {
  return gitWithEnv({}, ...args);
}

/**
 * The same, with extra environment.
 *
 * For the variables that are environment and nothing else — `GIT_COMMITTER_DATE` above
 * all. `git commit --date=` sets the *author* date; the committer date comes only from the
 * environment, and several of git's orderings sort by the committer date.
 */
export function gitWithEnv(env: Record<string, string>, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root(),
    encoding: 'utf8',
    // Node's default is 1 MB, and `git ls-files` on the `large` reference repository is
    // 1.9 MB of paths — which arrives not as a short read but as `spawnSync git ENOBUFS`
    // with `signal: 'SIGTERM'`, a failure that reads as git dying rather than as the
    // buffer. Measured while writing the size control that `large` exists for.
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...env },
  });
}

/**
 * Delete every `refs/gongjubao/backup/` ref, for a suite's teardown. A save, Abort, Skip or
 * side taken over a hand edit keeps a copy there, `reset()` leaves refs alone,
 * and a later case counting backup refs then counts these (b16gate: IT-CNF-003 K1).
 */
export function dropBackupRefs(): void {
  for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/gongjubao/backup/').split('\n').filter(Boolean)) git('update-ref', '-d', ref);
}

/** `git status --porcelain` for one path, as its two status characters. */
export function statusOf(path: string): string {
  const line = git('status', '--porcelain', '--', path).split('\n').find(Boolean);
  return line ? line.slice(0, 2) : '';
}

export async function api(): Promise<GongJuBaoApi> {
  const extension = vscode.extensions.getExtension<GongJuBaoApi>(EXTENSION_ID);
  if (!extension) throw new Error(`${EXTENSION_ID} is not installed in the host`);
  const exported = await extension.activate();
  if (!exported) throw new Error('the extension activated without returning its API — no git executable?');
  // `activate` no longer waits for the first scan (REQ-PERF-004), so this does. Without it
  // every test would race the discovery it depends on, and the failure would read as "the
  // repository is not there" rather than "it is not there *yet*".
  await exported.ready;
  stampGeneration(exported.sideBySide);
  checkUpcomingGit(exported);
  return exported;
}

/** Looked at once, before a test can change `git.path`. */
let upcomingGitChecked = false;
function checkUpcomingGit(exported: GongJuBaoApi): void {
  if (upcomingGitChecked) return;
  mustUseUpcomingGit(process.env.GONGJUBAO_GIT_NEXT, () => ({
    extension: exported.repositories.git.path,
    tests: execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(),
  }));
  upcomingGitChecked = true;
}

/**
 * The side-by-side host takes a write or a step only with the generation of the comparison it shows, as the page sends
 * it. A test that plays the page sends the one shown, unless it names one (also `undefined`, to test the refusal).
 */
const stamps = new WeakSet<object>();
function stampGeneration(view: GongJuBaoApi['sideBySide']): void {
  // Again after a test that put its own `receive` in place and deleted it afterwards.
  if (stamps.has(view.receive)) return;
  const real = view.receive.bind(view);
  const stamp: typeof view.receive = (message) => real('generation' in message ? message : { ...message, generation: view.shownGeneration });
  stamps.add(stamp);
  view.receive = stamp;
}

/**
 * Wait for a predicate, or fail saying what never became true.
 *
 * REQ-TST-023: a poll on a condition, never a fixed sleep on a hope. The interval below
 * is the poll interval — the reason this helper lives under `support/`, where the tier
 * check permits it, rather than inside a test.
 */
/**
 * How long a predicate is given before it is called a failure.
 *
 * **Two and a half times longer on Windows, and that is measured rather than generous.** The
 * same tier-2 suite takes **six minutes** on `windows-latest` against two on `ubuntu-latest` —
 * every `git` spawn pays for it — and at ten seconds the commit tests failed there and nowhere
 * else, with a *different* one failing on each run. A timeout that moves between cases is a
 * timeout that is too tight, not a defect that comes and goes. It stays under the 30 s mocha
 * allows a case, so a genuine hang is still reported as one.
 */
const DEFAULT_WAIT_MS = process.platform === 'win32' ? 25_000 : 10_000;

/**
 * The editor showing `uri`, once there is one.
 *
 * Not `window.activeTextEditor`: on VS Code 1.133 that can still be an editor from a closed
 * multi-file review after a diff has opened in front of it, so a test would set its caret in one file
 * and the command read the hunk from another.
 */
export async function editorFor(uri: vscode.Uri): Promise<vscode.TextEditor> {
  let found: vscode.TextEditor | undefined;
  await waitFor(() => {
    found = vscode.window.visibleTextEditors.find((editor) => editor.document.uri.toString() === uri.toString());
    return found !== undefined;
  }, `an editor showing ${uri.path}`);
  return found as vscode.TextEditor;
}

/**
 * `uri` in an editor, once its document holds what is on disk.
 *
 * An editor opened on a document VS Code still holds loaded shows the loaded text and reloads it
 * from disk afterwards (`FileEditorInput` resolves with `reload: { async: true }`, VS Code 1.145.2),
 * and a file watcher can be later still. A file git rewrote while it was loaded was shown stale for
 * a moment, and what a test read then (a CodeLens drawn for that version) went stale with the reload.
 */
export async function shownAsOnDisk(uri: vscode.Uri): Promise<vscode.TextEditor> {
  const editor = await vscode.window.showTextDocument(uri);
  await waitFor(() => editor.document.getText() === readFileSync(uri.fsPath, 'utf8'), `${uri.path} as it is on disk`);
  return editor;
}

/**
 * The titles a menu shows now among `commands` (DESIGN.md D12 A: a toggle is two commands, one title
 * per state): the manifest's items in `menu` for `view` whose `when` holds over the context keys the
 * extension published and the settings. The host hands the manifest over with package.nls.json
 * applied, so titles are the shown words. Only `&&` of `name == …`, `name != …`, `key` and `!key`
 * is read, with `view` and `config.…` as names; anything else in those items' clauses throws rather than guesses.
 */
export async function shownTitles(menu: string, view: string | undefined, commands: readonly string[]): Promise<string[]> {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  if (!extension) throw new Error(`${EXTENSION_ID} is not installed in the host`);
  const contributes = extension.packageJSON.contributes as {
    commands: { command: string; title: string }[];
    menus: Record<string, { command?: string; when?: string }[]>;
  };
  const keys = (await api()).contextKeys();
  const value = (name: string): unknown => (name.startsWith('config.')
    ? vscode.workspace.getConfiguration().get(name.slice('config.'.length))
    : keys[name]);
  const holds = (when: string): boolean => when.split('&&').map((term) => term.trim()).filter(Boolean).every((term) => {
    const compared = /^([\w.]+)\s*([!=])=\s*([\w.-]+)$/.exec(term);
    if (compared) return ((compared[1] === 'view' ? view : String(value(compared[1] as string))) === compared[3]) === (compared[2] === '=');
    const key = /^(!?)([\w.]+)$/.exec(term);
    if (!key) throw new Error(`shownTitles cannot read "${term}" in "${when}"`);
    return Boolean(value(key[2] as string)) !== (key[1] === '!');
  });
  const titles = new Map(contributes.commands.map((command) => [command.command, command.title]));
  return (contributes.menus[menu] ?? [])
    .filter((item) => item.command && commands.includes(item.command) && holds(item.when ?? ''))
    .map((item) => titles.get(item.command as string) ?? item.command as string);
}

/** The user's yes for `folder` and everything in it: for a case about something else than the trust of a repository in a temporary folder. */
export async function trustFolder(folder: string): Promise<void> {
  const { trust } = (await api()).repositories as unknown as { trust: { answer(repository: { root: string }, yes: boolean): Promise<void> } };
  await trust.answer({ root: folder }, true);
}

const replaced = new Map<object, { stub: unknown; before: unknown }>();

/**
 * Gives `view`, whose page the test plays, to the Log or the History. A suite that calls it also has `after(giveBackViews)`:
 * VS Code makes a view one time and then only shows it again, so without it the stub stays in each later suite.
 */
export function showStub(owner: { resolveWebviewView(view: never): void }, view: unknown): void {
  const held = owner as unknown as { view: unknown };
  const last = replaced.get(owner);
  replaced.set(owner, { stub: view, before: last && isStub(held.view, last.stub) ? last.before : held.view });
  owner.resolveWebviewView(view as never);
}
/** Also after the stub's dispose event, which takes the view from its owner. */
const isStub = (now: unknown, stub: unknown): boolean => now === stub || now === undefined;

/** The Log on show with a page that says nothing: it reloads for a changed repository or setting only then. */
export async function openLog(): Promise<void> {
  showStub((await api()).graph, {
    visible: true,
    webview: {
      options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: () => ({ dispose: () => undefined }), postMessage: () => Promise.resolve(true),
    },
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
    onDidDispose: () => ({ dispose: () => undefined }),
    show: () => undefined,
  });
}

/** The Log and the History get back the view that they had before the stubs of this suite. */
export function giveBackViews(): void {
  for (const [owner, { stub, before }] of replaced) {
    const held = owner as { view: unknown; questions: { gone(): void } };
    if (!isStub(held.view, stub)) continue;
    held.view = before;
    held.questions.gone();
  }
  replaced.clear();
}

/** Closes the side bar with the Changes and History views, whatever an earlier suite left open: their actions then ask in VS Code's popup (REQ-NTF-021). */
export async function hideChanges(): Promise<void> {
  const { changesPage, history } = await api() as unknown as { changesPage: { canAsk: boolean }; history: { questions: { canAsk: boolean } } };
  await vscode.commands.executeCommand('workbench.action.closeSidebar');
  await waitFor(() => !changesPage.canAsk && !history.questions.canAsk, 'the Changes and History views to be hidden');
}

/**
 * The merge view or the comparison asks in VS Code's popup until it loads another page, as it does while its page is not on
 * screen (REQ-NTF-021): for a test that answers the popup and not the page.
 */
export async function askInPopup(view: 'mergeEditor' | 'sideBySide'): Promise<void> {
  const shown = (await api() as unknown as Record<typeof view, { questions?: { canAsk: boolean; gone(): void } }>)[view];
  await waitFor(() => shown.questions?.canAsk === true, `the page of ${view} to run`);
  shown.questions!.gone();
}

/** Closes the panel with the Branches and Worktrees views, whatever an earlier suite left open: their commands then ask in VS Code's popup (REQ-NTF-021). */
export async function hideBranches(): Promise<void> {
  const { branchListTree, worktreesTree } = await api() as unknown as Record<'branchListTree' | 'worktreesTree', { canAsk: boolean }>;
  await vscode.commands.executeCommand('workbench.action.closePanel');
  await waitFor(() => !branchListTree.canAsk && !worktreesTree.canAsk, 'the Branches and Worktrees views to be hidden');
}

/**
 * Poll `predicate` until it holds, or fail naming `what`. `what` may be a function, read at the
 * timeout: a string built at the call describes the start of the wait, so it can report
 * "so far" one message although the wait has run 10 s past it.
 */
export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  what: string | (() => string),
  timeoutMs = DEFAULT_WAIT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      if (await predicate()) return;
      last = undefined;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out after ${timeoutMs}ms waiting for ${typeof what === 'function' ? what() : what}` +
          (last instanceof Error ? ` — last error: ${last.message}` : ''),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Run `work`, and report the longest the event loop went unserviced while it did.
 *
 * REQ-PERF-005's second clause — "MUST NOT block the UI thread at any point" — is not a
 * duration, it is a *shape*: the same 400 ms spent in one synchronous parse and spent
 * awaiting a child process are the same number and a different product. A timer sampling
 * itself is what tells them apart, because a blocked loop is exactly a timer that does not
 * fire.
 *
 * The interval here is a sampling period, not a sleep on a hope — which is why this lives
 * under `support/`, where REQ-TST-023's check permits one. It cannot see a block shorter
 * than its own period, so it is a floor on the lag and never a proof there was none.
 */
export async function withEventLoopLag<T>(
  work: () => Promise<T>,
): Promise<{ result: T; maxLagMs: number; maxGcMs: number; gcPauses: number; elapsedMs: number }> {
  const period = 10;
  let last = performance.now();
  let maxLag = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxLag = Math.max(maxLag, now - last - period);
    last = now;
  }, period);

  /**
   * **The garbage collector holds the same thread, and a lag timer cannot tell you so.**
   *
   * A stall is either work this extension is doing or the runtime reclaiming what it
   * allocated, and the two have opposite fixes — chunk the loop, or stop allocating. Node
   * reports GC as performance entries, so the answer costs one observer and removes a whole
   * class of guesswork: the stress pass measured a 306 ms stall "in the log" whose every
   * measured phase summed to 12 ms, which is the shape of a question nobody had asked.
   */
  let maxGc = 0;
  let gcPauses = 0;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      gcPauses += 1;
      maxGc = Math.max(maxGc, entry.duration);
    }
  });
  observer.observe({ entryTypes: ['gc'] });

  const started = performance.now();
  try {
    const result = await work();
    return {
      result,
      maxLagMs: maxLag,
      maxGcMs: maxGc,
      gcPauses,
      elapsedMs: performance.now() - started,
    };
  } finally {
    clearInterval(timer);
    observer.disconnect();
  }
}

/**
 * Run `work`, and report the longest an **unrelated command** took to answer while it did.
 *
 * REQ-PERF-008's acceptance is stated in exactly those terms — "during a full index build,
 * an unrelated command still responds within 100 ms" — and it is a different claim from
 * `withEventLoopLag`'s. A timer measures whether *this* thread turned; a command measures
 * the round trip another extension's command would take, which is the thing the requirement
 * says a blocked host freezes. Both halves of that trip need the extension host, so a
 * synchronous block shows up in it.
 *
 * `setContext` is the probe because it is somebody else's: a built-in, dispatched by the
 * workbench, sharing nothing with the code under measurement. A probe calling into this
 * extension would be timing the build from inside the build.
 *
 * The 10 ms pause between probes is a sampling period, not a sleep on a hope — the same
 * reason `withEventLoopLag` has one, and the same reason both live here rather than in a
 * test, where REQ-TST-023's check refuses a `setTimeout`. It cannot see a block that falls
 * between two probes, so the figure is a floor and never a proof there was none.
 */
export async function withCommandLatency<T>(
  work: () => Promise<T>,
): Promise<{ result: T; worstMs: number; probes: number; elapsedMs: number }> {
  let running = true;
  let worstMs = 0;
  let probes = 0;
  const probe = (async () => {
    while (running) {
      const started = performance.now();
      await vscode.commands.executeCommand('setContext', 'gongjubao.probe', probes);
      worstMs = Math.max(worstMs, performance.now() - started);
      probes += 1;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
  })();

  const started = performance.now();
  try {
    const result = await work();
    return { result, worstMs, probes, elapsedMs: performance.now() - started };
  } finally {
    running = false;
    await probe;
  }
}

/**
 * The git subcommand an invocation actually ran.
 *
 * **Not `args[0]`.** Every command goes through `baseArgs`, which prefixes a run of
 * `-c key=value` pairs pinning the environment, so the first argument is always `-c` and a
 * test filtering on `args[0] === 'fetch'` matches nothing — silently, and therefore passes.
 * That is exactly what happened to `IT-TW-014`'s "no `git worktree` process" assertion: it
 * shipped green while being unable to fail. This is the one place that knows the shape.
 */
export function subcommandOf(args: readonly string[]): string {
  let index = 0;
  while (args[index] === '-c') index += 2;
  return args[index] ?? '';
}

/** Every file row in the tree, whatever its depth. */
export function fileRows(changes: GongJuBaoApi['changes'], node?: ChangeRow): ChangeRow[] {
  const children = changes.getChildren(node);
  return children.flatMap((child) =>
    child.kind === 'file' ? [child] : fileRows(changes, child),
  );
}

/** The rows for one workspace-relative path, by section. */
export function rowsFor(changes: GongJuBaoApi['changes'], path: string): ChangeRow[] {
  return fileRows(changes).filter((row) => row.path === path || row.path.endsWith(`/${path}`));
}

/**
 * Commit `count` empty commits signed with a fresh ssh key that git trusts (an allowed-signers
 * file), so `%G?` answers `G` for each. Returns the undo: the signing config and the key go.
 */
export function signedCommits(count: number): () => void {
  const keys = mkdtempSync(join(tmpdir(), 'gongjubao-sig-'));
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(keys, 'key')]);
  writeFileSync(join(keys, 'allowed'), `signer@example.invalid ${readFileSync(join(keys, 'key.pub'), 'utf8')}`);
  git('config', 'gpg.format', 'ssh');
  git('config', 'user.signingkey', join(keys, 'key.pub'));
  git('config', 'gpg.ssh.allowedSignersFile', join(keys, 'allowed'));
  // t2fast: one shell runs the loop, not one spawn from the extension host per commit. Measured
  // in the host: 200 signed commits 2.8 s spawned one by one, 1.6 s from one shell.
  execFileSync('sh', ['-c', 'i=1; while [ "$i" -le "$1" ]; do git commit -q --allow-empty -S -m "signed $i" || exit 1; i=$((i + 1)); done', 'sh', String(count)], {
    cwd: root(),
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
  return () => {
    for (const key of ['gpg.format', 'user.signingkey', 'gpg.ssh.allowedSignersFile']) git('config', '--unset', key);
    rmSync(keys, { recursive: true, force: true });
  };
}

export function write(path: string, content: string): void {
  const full = join(root(), path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

export function remove(path: string): void {
  rmSync(join(root(), path), { force: true });
}

/**
 * Wait until the extension has stopped refreshing.
 *
 * Without this the suite lies. `reset()` runs `git reset --hard`, which writes
 * `.git/index`, which the state watcher sees — and REQ-GIT-012 debounces the resulting
 * refresh. That refresh lands *after* the test has made its change, so a test asserting
 * "the new file appears" passes on a status read triggered by the reset rather than by
 * the change it is testing. Two of the first three tests written here passed that way,
 * against an extension that does not watch the working tree at all.
 *
 * So: subscribe, and wait for the event stream to go quiet. It is a predicate on observed
 * events rather than a sleep on a hope — the interval only bounds how long "quiet" has to
 * hold.
 */
export async function quiesce(
  repositories: GongJuBaoApi['repositories'],
  quietMs = 600,
): Promise<void> {
  let last = Date.now();
  const subscription = repositories.onDidChange(() => {
    last = Date.now();
  });
  try {
    await waitFor(() => Date.now() - last > quietMs, 'the refresh stream to go quiet', 15_000);
  } finally {
    subscription.dispose();
  }
}

/**
 * Back to the seeded commit, with the extension's model agreeing before the test starts.
 *
 * Closing the editors matters: a document left open from the previous test keeps its
 * model alive, and several of the defects this suite exists for only appear on the
 * second open.
 */
export async function reset(): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  // REQ-DIF-114: the Compare view's comparisons outlive the editors; one test's roots are not the next test's.
  await vscode.commands.executeCommand('gongjubao.compare.closeAll');
  const extension = await api();
  const seed = git('rev-list', '--max-parents=0', 'HEAD').trim().split('\n')[0] as string;
  const settled = afterWatcherRefresh(extension.repositories, root());
  try {
    // Back to the *seed* commit, not to HEAD. A test that commits moves HEAD, and resetting
    // to it would leave the next test starting from whatever the last one happened to
    // build, and a test can then fail on `git commit` finding nothing to do.
    git('reset', '--hard', seed);
    // `.vscode` stays, and only its settings file goes: VS Code's watcher stops when the folder is deleted, and under
    // load a settings file written soon after the folder came back was never read (see `withWorkspaceSettings`).
    // Ignored, so no `git clean -fd` here or in a test, and no stash, deletes it.
    const exclude = resolve(root(), git('rev-parse', '--git-path', 'info/exclude').trim());
    if (!(existsSync(exclude) ? readFileSync(exclude, 'utf8') : '').split('\n').includes('/.vscode/')) {
      mkdirSync(dirname(exclude), { recursive: true });
      appendFileSync(exclude, '\n/.vscode/\n');
    }
    git('clean', '-fd');
    rmSync(join(root(), '.vscode', 'settings.json'), { force: true });
    mkdirSync(join(root(), '.vscode'), { recursive: true });
    // No case inherits another's stash: IT-SHV-002's entry failed IT-BRN-028 in every 0.11.7 release half.
    git('stash', 'clear');
    await extension.repositories.rescan();
    await waitFor(() => fileRows(extension.changes).length === 0, 'the tree to be empty after reset');
    if (!(await settled.done)) await quiesce(extension.repositories);
  } finally {
    settled.dispose();
  }
}

/**
 * Resolve once the refresh that the reset's own writes set off has run, and neither git nor
 * the repository model has stirred for `quietMs` after it — or `false` when that refresh was not
 * seen within `timeoutMs`, and the caller falls back to `quiesce`'s plain quiet window.
 *
 * t2speed: this is the event `quiesce`'s 600 ms window stood in for. `git reset --hard` always
 * writes the index and appends to the HEAD reflog, the state watcher sees it, and REQ-GIT-012's
 * debouncer runs exactly one `git status` no sooner than `REFRESH_DEBOUNCE.wait` after the first
 * write. Measured over 139 resets: one such status every time, starting 417–428 ms after the
 * reset's git and ending by 444 ms, and no git in the repository after it for the next 1.5 s.
 * The 600 ms window ended at 629 ms on every one of them, because the refresh changed nothing
 * and published nothing — so it never saw the refresh it existed for, it only outlasted it.
 *
 * Armed before the reset, so a status counts only if it started `REFRESH_DEBOUNCE.wait` or
 * more after the reset began: the rescan's own status starts well inside that. A debouncer whose
 * `maxWait` cut the delay short would fire sooner, be missed, and cost the fallback, not a race.
 */
function afterWatcherRefresh(
  repositories: GongJuBaoApi['repositories'],
  cwd: string,
  quietMs = 50,
  timeoutMs = 3_000,
): { done: Promise<boolean>; dispose(): void } {
  const armed = Date.now();
  let seen = false;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let finish: (ok: boolean) => void = () => undefined;
  const done = new Promise<boolean>((resolve) => { finish = resolve; });
  const stir = (): void => {
    clearTimeout(quiet);
    quiet = setTimeout(() => finish(true), quietMs);
  };
  const deadline = setTimeout(() => finish(false), timeoutMs);
  const observer = repositories.git.observe((record) => {
    if (record.cwd !== cwd) return;
    if (!seen && subcommandOf(record.args) === 'status'
      && Date.now() - record.durationMs >= armed + REFRESH_DEBOUNCE.wait) seen = true;
    if (seen) stir();
  });
  const changes = repositories.onDidChange(() => { if (seen) stir(); });
  return {
    done,
    dispose() {
      clearTimeout(quiet);
      clearTimeout(deadline);
      observer.dispose();
      changes.dispose();
    },
  };
}

/**
 * `work` with the executor's reviewer at level `all` (a test seam, as IT-RVW-007's and
 * IT-CNF-003's): a page with a command `cancel` picks is cancelled, any other approved. Every
 * message shown is recorded (`said`), and a question that offers `answer` is answered with it.
 * `pages` is each page's commands, so a case can show its page was reached (the control).
 */
export async function cancellingPages(
  cancel: (argv: readonly string[]) => boolean,
  work: () => Thenable<unknown>,
  answer?: string,
): Promise<{ pages: string[]; said: string[] }> {
  const executor = (await api()).repositories.git as unknown as { reviewer: unknown };
  const real = executor.reviewer;
  const pages: string[] = [];
  executor.reviewer = {
    level: () => 'all',
    review: async (plan: Plan, executable: (step: PlanStep) => string) => {
      pages.push(plan.steps.map((step) => step.argv.join(' ')).join('; '));
      return plan.steps.some((step) => cancel(step.argv)) ? 'cancel' : ticketFor(plan, executable);
    },
  };
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
  const said: string[] = [];
  const record = async (text: string, ...items: unknown[]) => { said.push(text); return items.find((item) => item === answer); };
  Object.assign(window, { showWarningMessage: record, showInformationMessage: record, showErrorMessage: record });
  try {
    await work();
  } finally {
    executor.reviewer = real;
    Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
  }
  return { pages, said };
}

/**
 * New Branch's name box is a `createQuickPick` whose typed text is the name. This
 * stands in for `vscode.window.createQuickPick` while it runs: the box it hands out types `name`
 * and presses Enter on the typed item, the first, as soon as it is shown. Whether the real box
 * does that with real keys is E2E-BRN-012's question; a tier-2 case only needs past it.
 */
export async function withBranchName<T>(name: string, run: () => Promise<T>): Promise<T> {
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = window.createQuickPick;
  window.createQuickPick = () => {
    const listeners: { change?: (value: string) => void; accept?: () => void; hide?: () => void } = {};
    const none = { dispose: () => undefined };
    const box = {
      title: '', placeholder: '', value: '',
      items: [] as readonly vscode.QuickPickItem[], selectedItems: [] as readonly vscode.QuickPickItem[],
      onDidChangeValue: (listener: (value: string) => void) => { listeners.change = listener; return none; },
      onDidAccept: (listener: () => void) => { listeners.accept = listener; return none; },
      onDidHide: (listener: () => void) => { listeners.hide = listener; return none; },
      show: () => {
        box.value = name;
        listeners.change?.(name);
        box.selectedItems = box.items.slice(0, 1);
        listeners.accept?.();
      },
      hide: () => listeners.hide?.(),
      dispose: () => undefined,
    };
    return box;
  };
  try {
    return await run();
  } finally {
    window.createQuickPick = saved;
  }
}

/**
 * The peak of the heap the host keeps alive while `during` runs, in MB above what it kept before. Each sample
 * is taken after a forced collection, so garbage not yet collected is not counted: the peak `heapUsed` read without
 * one swung 17–31 MB between runs of the same index build, the collector's timing more than the build's. `gc` is not
 * exposed in an extension host; the flag is set at run time and the function taken from a fresh context (as
 * IT-PERF-003 does). The interval is a sampling period, not a sleep on a hope (REQ-TST-023): a streamed build's live
 * heap is steady between chunks, and a peak shorter than the period is not seen. `during` gets the sample count, which
 * is what the meter's own controls wait on.
 */
export async function withLiveHeap(during: (samples: () => number) => Promise<unknown>, periodMs = 250): Promise<number> {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  gc();
  const base = process.memoryUsage().heapUsed;
  let peak = base;
  let count = 0;
  const sample = () => { gc(); peak = Math.max(peak, process.memoryUsage().heapUsed); count += 1; };
  const timer = setInterval(sample, periodMs);
  try {
    await during(() => count);
  } finally {
    clearInterval(timer);
  }
  sample();
  return (peak - base) / 1e6;
}

/** A git that holds the calls a test names until the test lets them go (`withGatedGit`). */
export interface GitGate {
  /** Hold every call with an argument equal to `token` or ending in `:token` (`add`, `update-index`, `HEAD:f.txt`). */
  hold(token: string): void;
  release(token: string): void;
  /** Whether a held call has reached the gate. */
  reached(token: string): boolean;
  /** Every call so far, in order, as its arguments joined by spaces. */
  calls(): string[];
}

/**
 * Run `body` with `gongjubao.git.path` on a wrapper that holds the named calls until they are released: a slow git
 * the test controls, so what waits on what is seen without a timer. Everything held is let go at the end.
 */
export async function withGatedGit<T>(body: (gate: GitGate) => Promise<T>): Promise<T> {
  const extension = await api();
  const config = vscode.workspace.getConfiguration('gongjubao');
  const dir = mkdtempSync(join(tmpdir(), 'gongjubao-gated-'));
  mkdirSync(join(dir, 'held'));
  mkdirSync(join(dir, 'reached'));
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const wrapper = join(dir, 'git');
  const log = join(dir, 'calls.log');
  // The wait is the gate's own: the test releases it by removing the file, never by a time.
  writeFileSync(wrapper, `#!/bin/sh
echo "$*" >> '${log}'
for arg in "$@"; do
  for held in '${dir}'/held/*; do
    [ -e "$held" ] || continue
    token=\${held##*/}
    case "$arg" in "$token"|*:"$token") : > '${dir}/reached/'"$token"; while [ -e "$held" ]; do sleep 0.01; done;; esac
  done
done
exec '${real}' "$@"
`);
  chmodSync(wrapper, 0o755);
  const before = extension.repositories.git.path;
  await config.update('git.path', wrapper, vscode.ConfigurationTarget.Global);
  await waitFor(() => extension.repositories.git.path === wrapper, 'the executor to use the gated git');
  const gate: GitGate = {
    hold: (token) => writeFileSync(join(dir, 'held', token), ''),
    release: (token) => rmSync(join(dir, 'held', token), { force: true }),
    reached: (token) => existsSync(join(dir, 'reached', token)),
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []),
  };
  try {
    return await body(gate);
  } finally {
    rmSync(join(dir, 'held'), { recursive: true, force: true });
    await config.update('git.path', undefined, vscode.ConfigurationTarget.Global);
    await waitFor(() => extension.repositories.git.path === before, 'the executor back on its git');
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * `uri`'s document as VS Code closes it: VS Code keeps a document an extension opened for 3 minutes, or until about 60
 * more are opened, and then closes it when no editor shows it. The object handed out keeps the state it had, with no
 * unsaved text. Here 70 other files are opened, and the close is waited for.
 */
export async function closedDocument(uri: vscode.Uri): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(uri);
  const folder = mkdtempSync(join(tmpdir(), 'gongjubao-closed-'));
  try {
    for (let index = 0; index < 70; index++) {
      const other = join(folder, `${index}.txt`);
      writeFileSync(other, `${index}\n`);
      await vscode.workspace.openTextDocument(other);
    }
    await waitFor(() => document.isClosed, 'VS Code to close the document');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  return document;
}
