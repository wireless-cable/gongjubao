import {
  COMMIT_MENU, UNPUSHED_TIP_PUSH, LOCAL_BRANCH_ACTIONS, REMOTE_BRANCH_ACTIONS, TAG_ACTIONS, isRefName,
  COMMIT_SECTION, REF_SECTION, refChipMenu,
} from './commit-menu';
import { MAX_SELECTION } from './selection';
import type { FromWebview, RefKind } from './protocol';
import type { Asking } from '../question';
import { FILE_SECTION, fileMenuMessage } from './files';
import { COLUMN_SECTION, columnMenuMessage } from './columns';
import { shownTitle } from '../history/pull-request';
import { message, type Message } from '../l10n/message';
import { isFullOid } from '../git/object-id';

/**
 * What the log's webview is allowed to ask the extension to do.
 *
 * Shared by both sides: the webview renders these items, and the extension refuses
 * anything that is not one of them. That second half is the point.
 *
 * A webview message is **not** trusted input, even though the page is ours. The CSP makes
 * script injection hard rather than impossible, and REQ-ARC-031 explicitly contemplates a
 * webview restored by VS Code from an *older build* posting messages this one never
 * wrote. Without this list, `invoke` would hand `message.command` straight to
 * `vscode.commands.executeCommand` with no restriction at all — any command in the window,
 * including other extensions' — and `fileAction` could reach any `gongjubao.*` command
 * with arguments of its choosing.
 *
 * REQ-CMD-012 already required that the in-webview menus "invoke the same commands as the
 * native menus". An allow-list is that requirement written down in a form the code can
 * enforce, rather than a promise each call site has to keep.
 */

/**
 * The commands the webview may ask for.
 *
 * Derived from the menus themselves — the commit menu's rows and the three ref-chip sets —
 * so the list cannot drift from what is actually offered. It was hand-written when only
 * five items existed, and widening the menu without widening this would have refused most
 * of it: an allow-list that has to be maintained beside the thing it guards is one that
 * will eventually disagree with it.
 */
const COMMIT_MENU_COMMANDS: ReadonlySet<string> = new Set([
  ...COMMIT_MENU.map((item) => item.id),
  UNPUSHED_TIP_PUSH.id,
  ...LOCAL_BRANCH_ACTIONS.map((action) => action.id),
  ...REMOTE_BRANCH_ACTIONS.map((action) => action.id),
  ...TAG_ACTIONS.map((action) => action.id),
]);

/** Whether the extension will run this command on the webview's say-so. */
export function isMenuCommand(command: unknown): command is string {
  return typeof command === 'string' && COMMIT_MENU_COMMANDS.has(command);
}

/**
 * The settings the webview may change (REQ-LOG-004…009, REQ-LOG-020…023).
 *
 * Only the view's own toggles. Without this, `setSetting` wrote whatever key it was given
 * under `gongjubao.log`, so a message could invent settings the manifest never declared
 * and leave them in the user's global configuration for ever.
 */
export const WRITABLE_SETTINGS = [
  'compactReferences', 'showTagNames', 'compactGraph',
  'hiddenColumns', 'dateFormat',
  'groupChangedFiles', 'diffPreview.location',
] as const;

type WritableSetting = (typeof WRITABLE_SETTINGS)[number];

const WRITABLE: ReadonlySet<string> = new Set(WRITABLE_SETTINGS);

export function isWritableSetting(name: unknown): name is WritableSetting {
  return typeof name === 'string' && WRITABLE.has(name);
}

/**
 * A value of the same kind as the setting's default: a boolean for a toggle, a string for
 * a choice, an array for a list. `isWritableSetting` limits the name; this limits what is
 * written under it, so a restored older page cannot leave `{}` in the user's settings.
 */
export function sameKind(value: unknown, reference: unknown): boolean {
  if (Array.isArray(reference)) return Array.isArray(value) && value.every((item) => typeof item === 'string');
  return reference !== undefined && reference !== null && typeof value === typeof reference;
}

/** The text filter's three fields, each of its own type. */
export function isTextFilter(message: Record<string, unknown>): message is
  { text: string; regex: boolean; matchCase: boolean } & Record<string, unknown> {
  return typeof message.text === 'string' && typeof message.regex === 'boolean'
    && typeof message.matchCase === 'boolean';
}

/**
 * A commit hash, as far as anything reaching git is concerned.
 *
 * Hex only, 4 to 64 characters. Every hash the webview holds came from `git log`, so this
 * rejects nothing legitimate — but a hash is interpolated into argument lists and a
 * revision expression is not a place to accept arbitrary text. `--end-of-options` already
 * stops it being read as a flag; this stops it being read as a revision *expression*,
 * where `HEAD@{1}` and `main^{/regex}` are both meaningful.
 */
const HASH = /^[0-9a-fA-F]{4,64}$/;

export function isCommitHash(value: unknown): value is string {
  return typeof value === 'string' && HASH.test(value);
}


/**
 * What an `invoke` message actually runs, or `null` to refuse it (REQ-LOG-121, REQ-ARC-031).
 *
 * **This is the seam that was wrong, so it is the seam that is tested.** The chip menu sent
 * the *ref name* in `hash`, and the check here was `isCommitHash` — false for `origin/main`,
 * so every chip action was refused with a console warning and nothing else. The decision was
 * six lines inside a webview message handler, where no tier could reach it; it is a function
 * now, and `UT-LOG-121` drives it with the messages the webview really sends.
 *
 * Refusing is the default: a webview restored by VS Code from an older build posts messages
 * this one never wrote (REQ-ARC-031), so an unrecognised shape runs nothing.
 */
export interface Invocation {
  readonly command: string;
  readonly args: readonly unknown[];
}

const REF_KINDS = new Set(['head', 'localBranch', 'remoteBranch', 'tag']);

const MULTI_COMMIT: ReadonlySet<string> = new Set(
  COMMIT_MENU.filter((item) => item.selection === 'any').map((item) => item.id));

export function invocationFor(message: {
  command?: unknown;
  hash?: unknown;
  other?: unknown;
  ref?: unknown;
}, selection: readonly string[] = []): Invocation | null {
  if (!isMenuCommand(message.command)) return null;

  // A ref chip's rows act on a ref, and a ref is not a hash. Checked as one rather than as
  // the other, which is the whole of the defect.
  if (message.ref != null) {
    const ref = message.ref as { name?: unknown; kind?: unknown };
    if (!isRefName(ref.name) || typeof ref.kind !== 'string' || !REF_KINDS.has(ref.kind)) return null;
    return { command: message.command, args: [{ name: ref.name, kind: ref.kind }] };
  }

  if (!isCommitHash(message.hash)) return null;
  if (message.other != null && !isCommitHash(message.other)) return null;
  // A row that takes any number of commits gets the whole selection, the clicked one first.
  // The webview sends only the clicked commit, so Revert, Drop, Squash and Cherry-Pick acted
  // on one commit of several. `selection` is the view's, already checked.
  if (MULTI_COMMIT.has(message.command) && selection.includes(message.hash)) {
    return { command: message.command, args: [message.hash, ...selection.filter((hash) => hash !== message.hash)] };
  }
  return { command: message.command, args: [message.hash, message.other ?? undefined] };
}

/**
 * What a commit row hands VS Code's menu (`data-vscode-context`), set when it is right-clicked. The
 * `when` clauses read `logSelection`, `logMerge` and `logTip`; the command gets the rest back through
 * `logMenuArguments`. `compare` is the selected pair in Compare Versions' order (`comparePair`).
 */
export function commitContext(row: {
  hash: string; selection: readonly string[]; merge: boolean; tip: string | null;
  compare?: { left: string; right: string } | null;
}): Record<string, unknown> {
  return {
    webviewSection: COMMIT_SECTION, preventDefaultContextMenuItems: true, hash: row.hash,
    selection: [...row.selection], logSelection: row.selection.length, logMerge: row.merge, logTip: row.tip ?? 'none',
    ...(row.compare ? { compare: [row.compare.left, row.compare.right] } : {}),
  };
}

/** What a ref chip hands VS Code's menu. */
export function refContext(name: string, kind: string): Record<string, unknown> {
  return { webviewSection: REF_SECTION, preventDefaultContextMenuItems: true, refName: name, logRefKind: kind };
}

/** Whether a command's first argument came from the Log's own menu. */
export function isLogMenuContext(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const section = (value as { webviewSection?: unknown }).webviewSection;
  return section === COMMIT_SECTION || section === REF_SECTION;
}

/**
 * The arguments a menu row's command takes, from the context VS Code hands it, or null to refuse it (REQ-ARC-031:
 * the context is the page's, so it is checked as the `invoke` message was). `hash` is the commit the menu was
 * opened on, for the click-time refusal; null for a ref chip.
 */
export function logMenuArguments(command: string, value: unknown): { hash: string | null; args: readonly unknown[] } | null {
  if (!isLogMenuContext(value)) return null;
  if (value.webviewSection === REF_SECTION) {
    // Only the rows of the chip's own kind: a tag's context does not run Delete Branch.
    const kind = value.logRefKind;
    if (!REF_KINDS.has(kind as string) || !refChipMenu(kind as RefKind).some((action) => action.id === command)) return null;
    const invocation = invocationFor({ command, ref: { name: value.refName, kind: value.logRefKind } });
    return invocation && { hash: null, args: invocation.args };
  }
  const hash = value.hash;
  if (!isFullHash(hash)) return null;
  const pair = command === 'gongjubao.compareVersions' ? fullHashes(value.compare, 2) : [];
  const invocation = invocationFor(pair.length === 2 ? { command, hash: pair[0], other: pair[1] } : { command, hash },
    fullHashes(value.selection, MAX_SELECTION));
  return invocation && { hash, args: invocation.args };
}

/** A row's context names commits as the Log listed them, in full (SHA-1 or SHA-256). */
function isFullHash(value: unknown): value is string {
  return typeof value === 'string' && isFullOid(value);
}

function fullHashes(value: unknown, max: number): string[] {
  return Array.isArray(value) ? (value as unknown[]).filter(isFullHash).slice(0, max) : [];
}

/**
 * What the page's own `invoke` may run: Compare Versions, the one command it still posts. Every other
 * row runs from VS Code's menu, behind the click-time refusal, so a page message cannot reach a rewrite.
 */
export function pageInvocation(sent: Parameters<typeof invocationFor>[0], selection: readonly string[] = []): Invocation | null {
  return sent.command === 'gongjubao.compareVersions' ? invocationFor(sent, selection) : null;
}

/** A Log view, as the menu's commands need it. */
export interface LogMenuOwner {
  /** The webview's id, as VS Code names it in the context (`webview`). */
  readonly webviewId: string;
  /** Whether this view lists the commit. */
  owns(hash: string): boolean;
  /** Why `command` cannot run on `hash` now, in the reference implementation's phrasing (REQ-LOG-091), or null. */
  refusal(command: string, hash: string, selectionCount: number): Promise<string | null>;
  /** A page message, as the page would have posted it: the changed-files and column-header menus' items. */
  receive(message: FromWebview): Promise<void>;
  /** The questions over the view's page (REQ-NTF-021). */
  readonly questions?: Asking;
}

/**
 * The changed-files pane's menu and the column header's are VS Code's own too. Their items are
 * what the drawn menus posted (`fileMenuMessage`, `columnMenuMessage`), run by the Log the menu was opened in, which
 * checks them as it checks every page message; null when the context is neither's.
 */
function pageMenuMessage(id: string, context: Record<string, unknown>): FromWebview | null | undefined {
  if (context.webviewSection === FILE_SECTION) return fileMenuMessage(id, context);
  if (context.webviewSection === COLUMN_SECTION) return columnMenuMessage(id, context);
  return undefined;
}

/** The commit is not a row of any Log now (a reload went back to the first page while the menu was open). */
export const notListed = (abbreviated: string): Message =>
  message('Commit {0} is no longer listed in the Log; right-click it again', abbreviated);

/**
 * Run `run` with the arguments the call carried, or, from the Log's menu, with the row's: only when the Log that
 * lists the commit allows it; otherwise the reason is shown as a warning and nothing runs. A ref
 * chip's row runs at once: its command asks about the ref itself. Anything else passes through as it came.
 */
export function runFromLogMenu(id: string, args: readonly unknown[], run: (...args: any[]) => unknown, deps: {
  readonly owners: Iterable<LogMenuOwner>;
  readonly warn: (text: Message | string) => void;
  /** A context this build does not accept (REQ-ARC-031: a restored older page), for the log. */
  readonly refused: (id: string) => void;
  /** The Log that the menu was opened in, told before `run`: it asks what the command asks. */
  readonly from?: (owner: LogMenuOwner | undefined) => void;
}): unknown {
  const [first] = args;
  const page = typeof first === 'object' && first !== null ? pageMenuMessage(id, first as Record<string, unknown>) : undefined;
  if (page !== undefined) {
    const all = [...deps.owners];
    const owner = all.find((each) => each.webviewId === (first as { webview?: unknown }).webview) ?? all[0];
    if (page === null || !owner) {
      deps.refused(id);
      return undefined;
    }
    return owner.receive(page);
  }
  if (!isLogMenuContext(first)) return run(...args);
  const invocation = logMenuArguments(id, first);
  if (!invocation) {
    deps.refused(id);
    return undefined;
  }
  const hash = invocation.hash;
  if (hash === null) {
    deps.from?.([...deps.owners].find((each) => each.webviewId === first.webview));
    return run(...invocation.args);
  }
  return (async () => {
    const all = [...deps.owners].filter((owner) => owner.owns(hash));
    const owner = all.find((each) => each.webviewId === first.webview) ?? all[0];
    if (!owner) {
      deps.warn(notListed(hash.slice(0, 8)));
      return undefined;
    }
    const selected = Array.isArray(first.selection) ? first.selection.length : 1;
    const reason = await owner.refusal(id, hash, Math.max(1, selected));
    if (reason !== null) {
      deps.warn(reason);
      return undefined;
    }
    deps.from?.(owner);
    return run(...invocation.args);
  })();
}

/** The hashes in a webview message: an array, hashes only, at most `max` (REQ-ARC-031). */
export function commitHashes(value: unknown, max: number): string[] {
  return Array.isArray(value) ? (value as unknown[]).filter(isCommitHash).slice(0, max) : [];
}

/**
 * REQ-LOG-139: the page's list of commits for the bundle's Quick Pick, as items: the first `max` entries, of those only
 * the ones whose hash is a commit hash; the subject one line with no controls, bidirectional marks or `$(` icon
 * syntax, at most 200 characters (`shownTitle`), the short hash when there is none.
 */
export function revisionChoices(value: unknown, max: number): { label: string; description: string; hash: string }[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).slice(0, max).flatMap((entry) => {
    const { hash, subject } = (typeof entry === 'object' && entry !== null ? entry : {}) as { hash?: unknown; subject?: unknown };
    if (!isCommitHash(hash)) return [];
    const label = typeof subject === 'string' ? shownTitle(subject) : '';
    return [{ label: label.trim() === '' ? hash.slice(0, 8) : label, description: hash.slice(0, 8), hash }];
  });
}

/**
 * DESIGN §7.4, every webview menu (REQ-LOG-131): the item a key moves focus to, from item `at` of `count`
 * (-1 when none has focus). The arrows wrap, Home and End jump; null for any other key, or no items.
 */
export function menuStep(key: string, at: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case 'ArrowDown': return (at + 1) % count;
    case 'ArrowUp': return at <= 0 ? count - 1 : at - 1;
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return null;
  }
}
