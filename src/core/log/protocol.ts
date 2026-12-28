/**
 * The one message type the extension and the webview share (REQ-ARC-031).
 *
 * A discriminated union, compiled into both sides, so a message the webview sends and a
 * message the extension expects cannot drift apart without the build failing. The
 * alternative — `postMessage(anything)` and a `switch` on strings at each end — fails at
 * runtime, in a webview, where the stack trace goes nowhere anyone is looking.
 *
 * REQ-ARC-031 also requires that an unknown kind is **logged and discarded, never thrown
 * on**. A webview outlives its extension across a reload: VS Code restores the view with
 * whatever HTML it had, and that older script can post a message this build has never
 * heard of. Throwing there kills the message pump and the graph goes dead with no error
 * anyone sees.
 */

/** Sent from the extension to the webview. */
import type { SignatureBadge } from './details';

export type ToWebview =
  /** `keep`: a reload nobody asked for; the page holds the row at the top of its view. */
  | { readonly kind: 'graph'; readonly rows: readonly GraphRow[]; readonly width: number; readonly more: boolean; readonly keep?: boolean }
  | { readonly kind: 'appendGraph'; readonly rows: readonly GraphRow[]; readonly width: number; readonly more: boolean }
  | { readonly kind: 'settings'; readonly settings: GraphSettings }
  /** `keep` (REQ-LOG-138): the selection kept over a filter change; the page keeps a multi-selection that holds it. */
  | { readonly kind: 'selection'; readonly hash: string | null; readonly keep?: boolean }
  | { readonly kind: 'busy'; readonly busy: boolean }
  | { readonly kind: 'details'; readonly details: CommitDetails | null }
  /** REQ-LOG-051: the short names of the refs that contain `hash`, answering `requestContained`. */
  | { readonly kind: 'contained'; readonly hash: string; readonly refs: readonly string[] }
  /**
   * REQ-NTF-013: the details pane is fetching, or has stopped.
   *
   * Separate from `busy`, which is the *graph* loading a page and drives the whole view's
   * `data-busy`. This is one pane's own wait, and the reported delay was in that pane
   * specifically: *"at the start, when clicking on this commit, the details view is not
   * opening. it took like 10seconds"*.
   */
  | { readonly kind: 'waiting'; readonly waiting: boolean; readonly key: string }
  | { readonly kind: 'focusFilter' }
  | {
    readonly kind: 'filters';
    readonly chips: readonly { readonly dimension: string; readonly label: string }[];
    readonly empty: boolean;
    /** REQ-GIT-005: set when the log is empty because a repository has no commits yet. */
    readonly unborn?: string;
    /** With `empty`: why there is no answer, in the place of "No commits matching filters". */
    readonly reason?: string;
    /** Why no repository is read, and the button to trust it (`RepositoryManager.withheldNotice`). */
    readonly withheld?: { readonly text: string; readonly button: string };
  }
  /**
   * REQ-LOG-131: each branch's tip and whether its upstream has it, for the menu context a commit row
   * hands VS Code (`logTip`). From the repositories' state, so it follows every change.
   */
  | { readonly kind: 'tips'; readonly tips: readonly (readonly [string, 'unpushed' | 'unpublished' | 'pushed'])[] }
  /**
   * What the *host* said about a commit's signature (REQ-LOG-119).
   *
   * Its own message, arriving after the rows, because asking GitHub is a network call and
   * REQ-LOG-119 forbids a page of log waiting on one. Only what changed is sent: a page whose
   * answers are all cached, or whose repository nobody may ask about, sends nothing at all.
   *
   * Carried **beside** git's own `signature` on the row rather than merged into it. The two
   * are different claims — git's is "this machine trusts the key", the host's is "the key is on
   * the account that pushed it" — and they disagree in both directions.
   */
  | {
    readonly kind: 'hostSignatures';
    readonly entries: readonly (readonly [string, 'verified' | 'unverified' | 'unknown'])[];
  }
  /**
   * git's own answer about the signatures of rows on screen (REQ-LOG-115).
   *
   * Asked after the rows, for the visible ones only: `%G?` runs the verifier once per signed
   * commit (200 ssh-signed commits: 1 247 ms with it, 3 ms without), so a page does not ask.
   */
  | {
    readonly kind: 'signatures';
    readonly entries: readonly (readonly [string, SignatureBadge | null])[];
  }
  | { readonly kind: 'error'; readonly message: string };

/** Sent from the webview to the extension. */
export type FromWebview =
  | { readonly kind: 'ready' }
  | { readonly kind: 'requestMore'; readonly after: string | null }
  /**
   * The rows the user has selected, newest interaction last (REQ-LOG-116).
   *
   * A **list**, from WP-5.23. It carried one `hash` until then, which is why
   * `Compare Versions` — `selection: 'two'` in `COMMIT_MENU` since WP-3.6 — could never be
   * enabled: the rule was right and nothing could put two hashes in front of it.
   */
  | { readonly kind: 'select'; readonly hashes: readonly string[] }
  /**
   * A menu command, and the row it was opened on.
   *
   * `other` is the **second** selected commit, and only `Compare Versions` sends it: the
   * command reads two hashes as "compare these two trees" (REQ-DIF-042), and with one hash
   * it fell through to asking for the other revision by hand — which is the whole of the
   * report that this two-row selection was already being ignored.
   */
  | { readonly kind: 'invoke'; readonly command: string; readonly hash: string | null;
      readonly other?: string | null;
      /** REQ-LOG-121: the chip this menu was opened on, in place of a hash. */
      readonly ref?: { readonly name: string; readonly kind: string } | null }
  | { readonly kind: 'setSetting'; readonly name: keyof GraphSettings; readonly value: boolean | string }
  | { readonly kind: 'requestDetails'; readonly hashes: readonly string[] }
  /** An item of the changed-files menu, VS Code's own; never accepted from the page (not in `FROM_WEBVIEW_KINDS`). */
  | { readonly kind: 'fileAction'; readonly action: string; readonly hash: string; readonly path: string }
  | { readonly kind: 'openFileDiff'; readonly hash: string; readonly path: string;
      /** REQ-LOG-062: diff against this parent (1-based) rather than the first. */
      readonly parent?: number }
  | { readonly kind: 'requestContained'; readonly hash: string }
  /** REQ-LOG-052: a hash in a commit message was followed. */
  | { readonly kind: 'goToRevision'; readonly revision: string }
  /** REQ-LOG-139: the commits a bundle's arrows point at, to choose one in a Quick Pick. */
  | { readonly kind: 'pickRevision'; readonly revisions: unknown }
  /** REQ-LOG-020: show or hide one column, from the header's menu. */
  | { readonly kind: 'toggleColumn'; readonly column: string }
  /** REQ-LOG-021: the header was dragged; the host normalises what it is sent. */
  | { readonly kind: 'setColumnLayout'; readonly layout: unknown }
  | { readonly kind: 'copy'; readonly text: string }
  | { readonly kind: 'setFilterText'; readonly text: string; readonly regex: boolean; readonly matchCase: boolean }
  | { readonly kind: 'removeFilter'; readonly dimension: string }
  | { readonly kind: 'resetFilters' }
  /** The button of `withheld`. */
  | { readonly kind: 'trustWithheld' }
  /** REQ-LOG-115: the visible rows whose signature is not known yet. */
  | { readonly kind: 'requestSignatures'; readonly hashes: readonly string[] }
  | { readonly kind: 'log'; readonly message: string };

export type Message = ToWebview | FromWebview;

/** One row as the webview needs it: the layout, plus what is drawn beside it. */
export interface GraphRow {
  readonly hash: string;
  readonly lane: number;
  readonly edges: readonly {
    readonly fromLane: number;
    readonly toLane: number;
    readonly target: string;
    readonly parentIndex: number;
  }[];
  readonly subject: string;
  readonly author: string;
  /** REQ-LOG-022 needs both identities to decide whether the row carries a marker. */
  readonly authorEmail: string;
  readonly committer: string;
  readonly committerEmail: string;
  /** ISO-8601, so the webview formats and the extension does not guess a locale. */
  readonly date: string;
  readonly refs: readonly Ref[];
  /**
   * REQ-LOG-115: what this row's signature is worth showing as, or `null` for unsigned.
   *
   * Four states rather than a boolean, because `%G?` reports six outcomes and a **bad**
   * signature rendered as merely unsigned is the one case where saying nothing is dangerous:
   * unsigned is the ordinary state of nearly every commit everywhere, and a failed signature
   * is a claim that did not hold.
   */
  readonly signature?: SignatureBadge | null;
  /** REQ-TW-005: the row's repository, an index into `GraphSettings.repositories`; absent with one repository. */
  readonly root?: number;
  /** Commits hidden inside a collapsed run beneath this row (REQ-LOG-008). */
  readonly collapsed?: number;
  /** REQ-LOG-122: the upstream a local branch has not got this commit from yet, as of the last fetch. */
  readonly incoming?: string;
  /** On the wire only, the row's straight pass-through segments left out (`packEdges`). */
  readonly implied?: true;
  /** The same, as the row's accessible name says it, translated (REQ-A11Y-020). */
  readonly incomingLabel?: string;
  /** REQ-BLM-034: set when the repository's ignore-revs file lists this commit, translated. */
  readonly ignoredLabel?: string;
  /** Set when the graph does not draw a segment to each parent (`MAX_LANES`): how many are left out, translated. */
  readonly undrawnLabel?: string;
  /** Which highlighters apply to this row (REQ-LOG-040). */
  readonly highlights: readonly string[];
}

/**
 * A ref chip (REQ-LOG-003).
 *
 * `kind` carries the distinction; the colour is the renderer's business. Keeping them
 * apart is what lets REQ-LOG-003's non-colour cue exist at all — a chip that only knows
 * "it is violet" cannot also render a prefix saying what violet meant.
 */
export interface Ref {
  readonly kind: RefKind;
  readonly name: string;
}

export const REF_KINDS = ['head', 'localBranch', 'remoteBranch', 'tag'] as const;
export type RefKind = (typeof REF_KINDS)[number];

/**
 * The details pane's payload (REQ-LOG-050, REQ-LOG-052, REQ-LOG-053).
 *
 * `signature` is `null` for an unsigned commit rather than a state meaning "unverified" —
 * REQ-LOG-050 requires that an unsigned commit shows nothing rather than a false negative.
 * Which refs contain the commit is not here: it is asked for separately (`requestContained`,
 * REQ-LOG-051), because `--contains` walks history from every ref and is far too expensive to
 * run per row.
 */
export interface CommitDetails {
  readonly hash: string;
  readonly abbreviated: string;
  readonly message: string;
  readonly author: { readonly name: string; readonly email: string; readonly date: string };
  readonly committer: { readonly name: string; readonly email: string; readonly date: string };
  readonly signature: { readonly state: string; readonly label: string; readonly signer: string; readonly key: string } | null;
  readonly root: string;
  readonly files: readonly { readonly status: string; readonly path: string; readonly from?: string }[];
  readonly links: readonly { readonly start: number; readonly end: number; readonly kind: string; readonly target: string }[];
  /** More than one selected: the union of their files, and no Compare Versions. */
  readonly selectionCount: number;
  readonly compare: { readonly left: string; readonly right: string } | null;
  /**
   * REQ-LOG-062: one merge commit's files against each parent in turn, `parent` 1-based as
   * git's `^n`. Empty for anything that is not a single merge commit.
   */
  readonly byParent: readonly { readonly parent: number; readonly abbreviated: string;
    readonly files: readonly { readonly status: string; readonly path: string; readonly from?: string }[] }[];
  /** REQ-LOG-063: the paths the Log is filtered by, which the pane can restrict itself to. */
  readonly filteredPaths: readonly string[];
}

/** The view's toggles (REQ-LOG-004…009), mirrored from settings into the webview. */
export interface GraphSettings {
  readonly compactReferences: boolean;
  readonly showTagNames: boolean;
  /** REQ-LOG-134: long links to arrows, lanes packed, the current branch in column 0. On by default. */
  readonly compactGraph: boolean;
  /**
   * REQ-TW-005: the workspace's repositories, each row's `root` an index into it; empty with one
   * repository, where a name on every row would say nothing.
   */
  readonly repositories: readonly { readonly root: string; readonly label: string; readonly slot: number }[];
  readonly preferCommitDate: boolean;
  readonly order: GraphOrder;
  readonly firstParentOnly: boolean;
  readonly noMerges: boolean;
  /** REQ-LOG-020…023, REQ-LOG-060, REQ-LOG-070. */
  readonly hiddenColumns: readonly string[];
  /** REQ-LOG-008: runs of linear history drawn as one row with a dotted segment. */
  readonly collapseLinearBranches: boolean;
  /** REQ-LOG-021: column order and widths, per workspace, normalised (`normaliseLayout`). */
  readonly columnLayout: { readonly order: readonly string[]; readonly widths: Readonly<Record<string, number>> };
  readonly dateFormat: string;
  readonly groupChangedFiles: string;
  readonly previewLocation: string;
  /** REQ-LOG-115: tint rows by signature. Off by default; see the setting's description. */
  readonly signatureTint: boolean;
  /** REQ-LOG-119: the host's verdicts are asked for (`log.hostVerification` is `github`), so the Hash column holds a third mark. */
  readonly hostVerification: boolean;
}

export const GRAPH_ORDERS = ['date', 'topological'] as const;
export type GraphOrder = (typeof GRAPH_ORDERS)[number];

/** Every `kind` in the union, for REQ-ARC-031's contract test to enumerate. */
export const TO_WEBVIEW_KINDS = [
  'graph', 'appendGraph', 'settings', 'selection', 'busy', 'details', 'contained', 'focusFilter', 'filters',
  'tips', 'error', 'waiting', 'hostSignatures', 'signatures',
] as const;

export const FROM_WEBVIEW_KINDS = [
  'ready', 'requestMore', 'select', 'invoke', 'setSetting', 'requestDetails', 'openFileDiff', 'requestContained', 'goToRevision', 'pickRevision', 'toggleColumn', 'setColumnLayout', 'copy',
  'setFilterText', 'removeFilter', 'resetFilters', 'trustWithheld', 'requestSignatures', 'log',
] as const;

/**
 * Narrow an incoming value to a message, or `null` when it is not one.
 *
 * Both ends run this on receipt. It answers "is this one of ours" and nothing more — the
 * payload is trusted once the kind is known, because both ends are compiled from this
 * file. What it must never do is throw: see the note at the top about a restored webview
 * outliving the build that made it.
 */
export function parseMessage<K extends string>(
  value: unknown,
  kinds: readonly K[],
): ({ kind: K } & Record<string, unknown>) | null {
  if (typeof value !== 'object' || value === null) return null;
  const kind = (value as { kind?: unknown }).kind;
  if (typeof kind !== 'string') return null;
  return (kinds as readonly string[]).includes(kind)
    ? (value as { kind: K } & Record<string, unknown>)
    : null;
}

/**
 * Whether a panel message has the one field every handler switches on (REQ-ARC-031).
 *
 * The rebase and merge editors key their messages on `type`, not `kind`, and took a typed
 * `event` straight from `onDidReceiveMessage`: a `null` or a string posted by a page VS Code
 * restored from an older build threw inside `void this.handle(event)` as an unhandled
 * rejection. Each field is still checked where it is used; this is only the
 * shape the switch needs.
 */
export function isTypedMessage(raw: unknown): raw is { type: string } & Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && typeof (raw as { type?: unknown }).type === 'string';
}

