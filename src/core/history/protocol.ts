/**
 * The History webview's protocol (REQ-HIS-032, REQ-ARC-031).
 *
 * A webview message is not trusted input. REQ-ARC-031 contemplates a webview restored from an
 * older build posting messages this one never wrote, and the log's own dispatch records what
 * that costs when it is not checked: before `FILE_ACTIONS` was matched against a declared set,
 * any `gongjubao.*` command was reachable with arguments of the sender's choosing.
 *
 * So every message this view accepts is named here, and the adapter refuses anything else.
 */

/** One row of the accordion, as the extension sends it. */
export interface HistoryRow {
  readonly hash: string;
  readonly subject: string;
  readonly author: string;
  readonly date: string;
  /** REQ-HIS-002: the rename point, and both paths, when a revision renamed the file. */
  readonly rename?: { readonly from: string; readonly to: string };
  /** REQ-BLM-034: set when the repository's ignore-revs file lists this revision. */
  readonly ignored?: boolean;
  /** REQ-HIS-011: the marker row that ends a range trail; it has no diff to expand. */
  readonly terminal?: boolean;
}

/** A tab of the History view (REQ-HIS-022, REQ-HIS-023); a following tab's label is its path alone, or empty. */
export interface HistoryTab {
  readonly label: string;
  readonly kind: 'following' | 'pinned';
  readonly active: boolean;
}

export type ToHistory =
  | { readonly kind: 'rows'; readonly rows: readonly HistoryRow[]; readonly tabs: readonly HistoryTab[];
      readonly empty: string | null; readonly path: string | null;
      /** The button after `empty`, when a repository is not read until it is trusted (`trustWithheld`). */
      readonly trust?: string;
      /**
       * Which revision's diff is open, as the **extension** knows it (REQ-HIS-032).
       *
       * The page cannot be the only holder of this, persisted through `setState`. Measured
       * in a rendered window: after the view is hidden and shown again the page comes back
       * with no state at all, so the open row collapses — while `expanded` in the extension
       * has not moved. The two would disagree and only one of them would have the diff.
       *
       * So the extension is the authority and the page follows it. The page still opens a
       * row optimistically on a click, because waiting a round trip to draw the panel is a
       * visible lag; the next `rows` confirms it. What that costs is a publish already in
       * flight when the click happens — it carries the previous value and undoes the click
       * until the one after it, a few milliseconds while a history is streaming.
       */
      readonly open: string | null;
      /**
       * REQ-PERF-012 / REQ-LOG-102: how many more the last query would have returned, or
       * `null` when this is the whole history.
       *
       * The first screen is bounded — an unbounded `git log --follow` on a long-lived file
       * is eighteen seconds — and a bounded answer must never look like a complete one. The
       * page renders this as a row the user can act on, not as a number in a corner.
       */
      readonly truncated: boolean }
  /** The diff of `path` in the commit of the open row, or the reason there is none. The page drops one of another file than its rows. */
  | { readonly kind: 'diff'; readonly path: string; readonly hash: string; readonly diff: string; readonly note: string | null }
  /**
   * REQ-NTF-013: a wait has begun or ended.
   *
   * Sent rather than inferred from `rows`, because the two are not the same event: a query
   * that returns nothing still ends, and a query that streams sends `rows` repeatedly while
   * it is still running. `key` identifies the operation so its curve is its own.
   */
  | { readonly kind: 'waiting'; readonly waiting: boolean; readonly key: string };

/** The two actions REQ-HIS-032 puts in the expanded diff's menu. */
export const HISTORY_ACTIONS = [
  { id: 'cherryPickChange', title: "Apply This File's Changes" },
  { id: 'revertChange', title: "Revert This File's Changes" },
  /**
   * REQ-HIS-027: two revisions compared against each other.
   *
   * In the menu rather than in a toolbar because it is the *second* selected row that makes
   * it meaningful, and the menu is where the row that was right-clicked is already known.
   */
  { id: 'compareVersions', title: 'Compare Versions' },
] as const;

export type HistoryActionId = (typeof HISTORY_ACTIONS)[number]['id'];

export type FromHistory =
  /** A row was activated: the accordion opens, closes, or moves (REQ-HIS-032). */
  | { readonly kind: 'activate'; readonly hash: string }
  /** Open the file at that revision. */
  | { readonly kind: 'openRevision'; readonly hash: string }
  /** REQ-PERF-012: the user asking for the rest of a bounded history. */
  | { readonly kind: 'loadMore' }
  /** The button of `trust`. */
  | { readonly kind: 'trustWithheld' }
  | { readonly kind: 'selectTab'; readonly index: number }
  | { readonly kind: 'closeTab'; readonly index: number }
  /**
   * Apply or revert part of the expanded change.
   *
   * `lines` are 1-based, inclusive ranges **in the diff's new-file coordinates**, which is
   * what `selectionFromRanges` documents and what the webview can report from its own
   * rendering. Absent means the whole of the commit's change to this file.
   */
  /** REQ-HIS-004: one of `HISTORY_MENU`'s commands, for this row. */
  /** `whole` picks the whole-commit twin of a row that also acts on the file alone. */
  | { readonly kind: 'command'; readonly command: string; readonly hash: string; readonly whole?: boolean }
  | { readonly kind: 'action'; readonly action: HistoryActionId; readonly hash: string;
      readonly lines?: ReadonlyArray<{ readonly start: number; readonly end: number }>;
      /** REQ-HIS-027: the other selected revision, for a comparison between two. */
      readonly other?: string };

/**
 * A commit id as the History rows carry it (webharden): hex only, never a revision expression.
 * The same rule as the Log's `isCommitHash`, written here because importing `core/log/menu` into
 * this module closes an import cycle.
 */
const isCommitId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-fA-F]{4,64}$/.test(value);

/** Whether a message from the webview is one this build wrote. */
export function isFromHistory(value: unknown): value is FromHistory {
  if (typeof value !== 'object' || value === null) return false;
  const message = value as { kind?: unknown; hash?: unknown; index?: unknown; action?: unknown };
  switch (message.kind) {
    // webharden: every kind that carries a hash carries a commit id, never a revision expression
    // (`HEAD~1`, `--output=…`), since each is handed to git.
    case 'activate':
    case 'openRevision':
      return isCommitId(message.hash);
    case 'selectTab':
    case 'closeTab':
      return typeof message.index === 'number' && Number.isInteger(message.index) && message.index >= 0;
    case 'action': {
      const other = (message as { other?: unknown }).other;
      return isCommitId(message.hash) && (other === undefined || isCommitId(other))
        && HISTORY_ACTIONS.some((action) => action.id === message.action);
    }
    case 'command':
      // REQ-HIS-004: only a command the row menu offers.
      return isCommitId(message.hash) && historyMenuEntry((message as { command?: unknown }).command,
        (message as { whole?: unknown }).whole) !== undefined;
    // No payload to check: the request carries nothing the sender chooses, which is what
    // makes it safe to accept from a page restored by an older build.
    case 'loadMore':
    case 'trustWithheld':
      return true;
    default:
      return false;
  }
}

/**
 * REQ-HIS-004: the history row's context menu.
 *
 * Transcribed from the verified `Vcs.FileHistory.ContextMenu` group plus Git's additions,
 * mapped onto this extension's command ids.
 *
 * `whole`: the row covers the whole commit; the file then only names the repository.
 * Without it, Copy Diff and Save Patch… cover the followed file's change only.
 */
export const HISTORY_MENU: readonly { readonly id: string; readonly title: string; readonly whole?: true }[] = [
  { id: 'gongjubao.copyRevisionNumber', title: 'Copy Revision Number' },
  { id: 'gongjubao.copyCommitPatch', title: 'Copy Diff for This File' },
  { id: 'gongjubao.copyCommitPatch', title: 'Copy Diff for Whole Commit', whole: true },
  { id: 'gongjubao.saveCommitPatch', title: 'Save Patch for This File…' },
  { id: 'gongjubao.saveCommitPatch', title: 'Save Patch for Whole Commit…', whole: true },
  { id: 'gongjubao.getVersion', title: 'Get Version' },
  { id: 'gongjubao.showFileAtRevision', title: 'Show File at Revision' },
  { id: 'gongjubao.compareWithLocal', title: 'Compare with Local' },
  { id: 'gongjubao.showCommitDiffForFile', title: 'Show Diff' },
  { id: 'gongjubao.showDiffInNewWindow', title: 'Show Standalone Diff' },
  { id: 'gongjubao.showAllAffected', title: 'Show All Affected Files' },
  { id: 'gongjubao.annotateRevision', title: 'Blame' },
  { id: 'gongjubao.addToIgnoreRevsFile', title: 'Ignore in Blame: Add to Ignore-Revs File' },
  { id: 'gongjubao.ignoreRevisionForSession', title: 'Ignore in Blame for This Session' },
  { id: 'gongjubao.selectInLog', title: 'Show in VCS Log' },
  { id: 'gongjubao.revertCommit', title: 'Revert Commit' },
  { id: 'gongjubao.fixupTo', title: 'Fixup…' },
  { id: 'gongjubao.squashInto', title: 'Squash Into…' },
  { id: 'gongjubao.createTag', title: 'New Tag…' },
  // REQ-EDT-056.
  { id: 'gongjubao.openCommitOnRemote', title: 'Open Commit on Remote' },
  { id: 'gongjubao.copyCommitLink', title: 'Copy Commit Link' },
  // REQ-EDT-057: the file names the repository.
  { id: 'gongjubao.openPullRequest', title: 'Open Pull Request' },
];

type HistoryMenuCommand = string;

/** The menu row a page's `command` message names: its command, and `whole` true, false or absent (an older page). */
function historyMenuEntry(command: unknown, whole: unknown): (typeof HISTORY_MENU)[number] | undefined {
  if (whole !== undefined && typeof whole !== 'boolean') return undefined;
  return HISTORY_MENU.find((entry) => entry.id === command && (entry.whole === true) === (whole === true));
}

/**
 * REQ-HIS-004: the command one History row's menu entry runs, with the arguments it takes.
 *
 * The commands were written for other surfaces and take different shapes — a commit, a commit
 * and a repository-relative path, or a commit and the file's URI — so the row's two facts are
 * given to each in its own. `null` for an id the menu does not offer: the webview is not
 * trusted to name commands (REQ-CMD-012). The table had 14 rows, three of them naming the
 * wrong command, and the menu offered none of them.
 */
export function historyMenuInvocation(
  command: string,
  hash: string,
  path: string,
  file: string,
  whole = false,
): { command: HistoryMenuCommand; args: unknown[] } | null {
  const row = historyMenuEntry(command, whole);
  if (!row) return null;
  if (row.whole) return { command: row.id, args: [hash, file, true] };
  switch (row.id) {
    case 'gongjubao.getVersion':
    case 'gongjubao.showFileAtRevision':
    case 'gongjubao.compareWithLocal':
    case 'gongjubao.showDiffInNewWindow':
      return { command: row.id, args: [hash, path] };
    // From a file's History the patch is that file's change only (the whole commit's rows returned above). The file
    // names the repository whose ignore-revs file the commit goes to.
    case 'gongjubao.showCommitDiffForFile':
    case 'gongjubao.copyCommitPatch':
    case 'gongjubao.saveCommitPatch':
    case 'gongjubao.addToIgnoreRevsFile':
    case 'gongjubao.ignoreRevisionForSession':
    case 'gongjubao.openCommitOnRemote':
    case 'gongjubao.copyCommitLink':
    case 'gongjubao.openPullRequest':
      return { command: row.id, args: [hash, file] };
    case 'gongjubao.annotateRevision':
      return { command: row.id, args: [file, hash] };
    default:
      return { command: row.id, args: [hash] };
  }
}

/**
 * The History row menu is VS Code's own, `webview/context` contributions over the
 * row's `data-vscode-context` (`historyContext`). One entry per row of the drawn menu it replaced (REQ-HIS-004,
 * REQ-HIS-027, REQ-HIS-032), in groups VS Code separates. `command` is what the menu shows and runs: the
 * extension's own command where one says the same thing, so its title and key are the ones shown everywhere else; a
 * History-only command where none does (the change's two actions, the file-only patch twins, Blame, which as a text
 * editor command would not run from a webview). `run` is what it does, as the page's message did. `when` hides what
 * cannot run: Compare without a second revision, a rewrite during an operation.
 */
export const HISTORY_SECTION = 'historyRow';

export interface HistoryMenuEntry {
  readonly command: string;
  readonly group: string;
  readonly when?: string;
  readonly run: { readonly action: HistoryActionId; readonly lines?: true } | { readonly command: string; readonly whole?: true };
}

export const HISTORY_NATIVE_MENU: readonly HistoryMenuEntry[] = [
  { command: 'gongjubao.historyCherryPickChange', group: '1_change', when: '!historyLines', run: { action: 'cherryPickChange' } },
  { command: 'gongjubao.historyCherryPickLines', group: '1_change', when: 'historyLines', run: { action: 'cherryPickChange', lines: true } },
  { command: 'gongjubao.historyRevertChange', group: '1_change', when: '!historyLines', run: { action: 'revertChange' } },
  { command: 'gongjubao.historyRevertLines', group: '1_change', when: 'historyLines', run: { action: 'revertChange', lines: true } },
  { command: 'gongjubao.historyCompareVersions', group: '1_change', when: 'historyCompare', run: { action: 'compareVersions' } },
  { command: 'gongjubao.copyRevisionNumber', group: '2_inspect', run: { command: 'gongjubao.copyRevisionNumber' } },
  { command: 'gongjubao.historyCopyFilePatch', group: '2_inspect', run: { command: 'gongjubao.copyCommitPatch' } },
  { command: 'gongjubao.copyCommitPatch', group: '2_inspect', run: { command: 'gongjubao.copyCommitPatch', whole: true } },
  { command: 'gongjubao.historySaveFilePatch', group: '2_inspect', run: { command: 'gongjubao.saveCommitPatch' } },
  { command: 'gongjubao.saveCommitPatch', group: '2_inspect', run: { command: 'gongjubao.saveCommitPatch', whole: true } },
  { command: 'gongjubao.getVersion', group: '3_show', run: { command: 'gongjubao.getVersion' } },
  { command: 'gongjubao.showFileAtRevision', group: '3_show', run: { command: 'gongjubao.showFileAtRevision' } },
  { command: 'gongjubao.compareWithLocal', group: '3_show', run: { command: 'gongjubao.compareWithLocal' } },
  { command: 'gongjubao.showCommitDiffForFile', group: '3_show', run: { command: 'gongjubao.showCommitDiffForFile' } },
  { command: 'gongjubao.showDiffInNewWindow', group: '3_show', run: { command: 'gongjubao.showDiffInNewWindow' } },
  { command: 'gongjubao.showAllAffected', group: '3_show', run: { command: 'gongjubao.showAllAffected' } },
  { command: 'gongjubao.historyBlameRevision', group: '4_blame', run: { command: 'gongjubao.annotateRevision' } },
  { command: 'gongjubao.addToIgnoreRevsFile', group: '4_blame', run: { command: 'gongjubao.addToIgnoreRevsFile' } },
  { command: 'gongjubao.ignoreRevisionForSession', group: '4_blame', run: { command: 'gongjubao.ignoreRevisionForSession' } },
  { command: 'gongjubao.selectInLog', group: '5_navigate', run: { command: 'gongjubao.selectInLog' } },
  { command: 'gongjubao.revertCommit', group: '6_rewrite', run: { command: 'gongjubao.revertCommit' } },
  { command: 'gongjubao.fixupTo', group: '6_rewrite', when: 'gongjubao.operationInProgress == none', run: { command: 'gongjubao.fixupTo' } },
  { command: 'gongjubao.squashInto', group: '6_rewrite', when: 'gongjubao.operationInProgress == none', run: { command: 'gongjubao.squashInto' } },
  { command: 'gongjubao.createTag', group: '7_create', run: { command: 'gongjubao.createTag' } },
  { command: 'gongjubao.openCommitOnRemote', group: '8_remote', when: 'gongjubao.hasRemote', run: { command: 'gongjubao.openCommitOnRemote' } },
  { command: 'gongjubao.copyCommitLink', group: '8_remote', when: 'gongjubao.hasRemote', run: { command: 'gongjubao.copyCommitLink' } },
  { command: 'gongjubao.openPullRequest', group: '8_remote', when: 'gongjubao.hasRemote', run: { command: 'gongjubao.openPullRequest' } },
];

/** Selected line ranges as the page reports them: positive integers, start before end, a bounded count (REQ-ARC-031). */
function lineRanges(value: unknown): Array<{ start: number; end: number }> | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 10_000) return null;
  const ranges = value.map((range: { start?: unknown; end?: unknown } | null) => ({ start: range?.start, end: range?.end }));
  const valid = ranges.every((range) => Number.isInteger(range.start) && Number.isInteger(range.end)
    && (range.start as number) > 0 && (range.start as number) <= (range.end as number));
  return valid ? ranges as Array<{ start: number; end: number }> : null;
}

/**
 * What a History row hands VS Code's menu, set when it is right-clicked: `historyLines` and `historyCompare` for the
 * `when` clauses, and the facts the item runs on. `lines`, the diff lines selected (REQ-HIS-032); `other`, the second
 * revision marked for Compare (REQ-HIS-027).
 */
export function historyContext(row: {
  hash: string; lines?: ReadonlyArray<{ start: number; end: number }> | undefined; other?: string | null;
}): Record<string, unknown> {
  return {
    webviewSection: HISTORY_SECTION, preventDefaultContextMenuItems: true, hash: row.hash,
    historyLines: (row.lines?.length ?? 0) > 0, historyCompare: row.other != null && row.other !== row.hash,
    ...(row.lines?.length ? { lines: row.lines.map(({ start, end }) => ({ start, end })) } : {}),
    ...(row.other != null && row.other !== row.hash ? { other: row.other } : {}),
  };
}

/** Whether a command's first argument came from the History's menu. */
export function isHistoryMenuContext(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && (value as { webviewSection?: unknown }).webviewSection === HISTORY_SECTION;
}

/**
 * The message the History runs for a menu entry clicked on a row (REQ-ARC-031: the context is the page's, so it is
 * checked as its messages are), or null to refuse it: a command the menu does not hold, a revision that is not a
 * commit id, lines that are not ranges, an item hidden for this context (no second revision, no lines).
 */
export function historyMenuMessage(command: string, context: unknown): FromHistory | null {
  if (!isHistoryMenuContext(context)) return null;
  const entry = HISTORY_NATIVE_MENU.find((each) => each.command === command);
  if (!entry || !isCommitId(context.hash)) return null;
  const hash = context.hash;
  const run = entry.run;
  if ('command' in run) return { kind: 'command', command: run.command, hash, ...(run.whole ? { whole: true } : {}) };
  if (run.action === 'compareVersions') {
    return isCommitId(context.other) && context.other !== hash ? { kind: 'action', action: run.action, hash, other: context.other } : null;
  }
  if (!run.lines) return { kind: 'action', action: run.action, hash };
  const lines = lineRanges(context.lines);
  return lines ? { kind: 'action', action: run.action, hash, lines } : null;
}

/** What the page itself may post: every row item runs from VS Code's menu, so not `command` or `action`. */
export function isFromHistoryPage(value: unknown): value is FromHistory {
  return isFromHistory(value) && value.kind !== 'command' && value.kind !== 'action';
}
