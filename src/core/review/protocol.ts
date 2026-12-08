/**
 * Review mode: the messages between the review page and its host (REQ-ARC-031).
 *
 * The page is a yes/no oracle. It receives `PlanView`, text already quoted, redacted and
 * localised, links by index, never an argv, a path or a URL it could send back; it answers with
 * a decision keyed by the plan id and the load's nonce. The host checks both and the plan's
 * state (`nextState`), and the executor checks the ticket (`plan.ts`) — two locks.
 *
 * Imported by the host panel and by the page, so nothing here reaches `plan.ts` (which uses
 * `node:crypto`); the host builds the view in `view.ts`.
 */

import type { Message } from '../l10n/message';
import type { Link } from './describe';

/** The most of a step's input the page receives; its size and sha256 are always shown. */
export const STDIN_SHOWN = 64 * 1024;

export interface StepView {
  /** The step's heading: its own title, or the plan's for a one-command plan, or null ("Step n"). */
  readonly title: string | null;
  /** The command line as a person would type it, word by word (each shown isolated, left to right). */
  readonly words: readonly string[];
  readonly network: boolean;
  /** The input git reads, in a collapsible box: its kind, size and sha256, and at most `STDIN_SHOWN` of its text. */
  readonly stdin?: { readonly kind: string; readonly bytes: number; readonly sha256: string; readonly text: string; readonly truncated: boolean };
  readonly env: readonly string[];
  readonly followups: readonly string[];
  readonly tolerateFailure: boolean;
  /**
   * Shown, never run on the ticket (`PlanStep.displayOnly`): no Copy button, and `placeholders`
   * names the words (indices into `words`) that stand for a value known only later, drawn unquoted
   * in the secondary colour, so nobody pastes a command that fails.
   */
  readonly displayOnly?: boolean;
  readonly placeholders?: readonly number[];
}

export interface PlanView {
  readonly planId: string;
  readonly nonce: string;
  readonly title: string;
  readonly what: string;
  readonly how: string | null;
  readonly result: string | null;
  readonly generic: boolean;
  readonly repository: string;
  readonly batch: string | null;
  readonly steps: readonly StepView[];
  readonly recovery: readonly StepView[];
  readonly files: readonly string[];
  readonly moreFiles: number;
  readonly refs: readonly string[];
  readonly remote: string | null;
  readonly outside: readonly string[];
  readonly hooks: readonly string[];
  /** The links' labels; the page sends back an index, the host keeps the targets. */
  readonly links: readonly string[];
  /** Warnings above the steps: what moved in the repository while the page was open. */
  readonly notes: readonly string[];
  /** Whether the Dry run button is shown (`dryRunAllowed`): hidden when dry runs are off, for a plan whose hooks run on Resume, and for a plan that reaches a remote. */
  readonly dryRun: boolean;
  /** REQ-CMT-095: a commit's hooks, run on Resume; null for a plan without them. */
  readonly gate: HookGateView | null;
}

/**
 * REQ-CMT-095: `pending` until Resume, `running` while the hooks run, then `passed` (Continue or
 * Cancel) or `failed` (Cancel only). `hooks` is each hook's run; `changed`, what the hooks changed in the repository
 * (the fingerprint taken again); `message`, the commit message as the hooks left it.
 */
export interface HookGateView {
  readonly state: 'pending' | 'running' | 'passed' | 'failed';
  readonly names: readonly string[];
  readonly hooks: readonly RunStepView[];
  readonly changed: readonly string[];
  readonly message: string | null;
}

/** The page's words, localised by the host: the page holds no English (DESIGN.md). */
export interface ReviewLabels {
  readonly toolbar: string;
  readonly dryRun: string; readonly dryRunTitle: string;
  readonly cancel: string; readonly cancelTitle: string;
  readonly continue: string; readonly continueTitle: string;
  readonly status: string;
  readonly repository: string; readonly remote: string; readonly files: string; readonly moreFiles: string;
  /** REQ-RVW-024: the folded list's count, and a file row's tooltip. */
  readonly fileCount: string; readonly openDiff: string;
  readonly refs: string; readonly hooks: string; readonly outside: string;
  readonly help: string; readonly steps: string; readonly step: string; readonly network: string; readonly tolerated: string;
  readonly copyStep: string; readonly input: string; readonly truncated: string; readonly environment: string;
  readonly recovery: string; readonly expected: string; readonly generic: string;
  /** The dry run and Apply. */
  readonly apply: string; readonly applyTitle: string; readonly resume: string; readonly resumeTitle: string;
  readonly close: string; readonly closeTitle: string; readonly stopTitle: string;
  readonly openWindow: string; readonly reveal: string; readonly copyPath: string; readonly theCopy: string;
  readonly open: string; readonly diff: string; readonly changed: string; readonly conflicts: string;
  readonly alsoRuns: string; readonly differs: string; readonly debug: string; readonly copyDebug: string; readonly console: string;
  readonly output: string;
  readonly states: Readonly<Record<RunState, string>>;
  readonly resolved: string; readonly diffDryRun: string; readonly again: string; readonly againTitle: string; readonly applyWait: string;
  /** The toolbar's status and the waiting indicator while the host works on a decision. */
  readonly working: string;
  /** The tooltip of a button that is off while the host works, and of Cancel while Apply runs. */
  readonly workingTitle: string; readonly applyRuns: string;
  /** REQ-CMT-095: Resume, the gate's section and its sentences, and Continue's tooltip while a hook failed. */
  readonly runHooks: string; readonly runHooksTitle: string; readonly gateHeading: string;
  readonly gatePending: string; readonly gatePassed: string; readonly gateFailed: string;
  readonly gateChanged: string; readonly gateMessage: string; readonly gateBlocked: string; readonly gateWaits: string;
}

/** A step of the plan as the dry run (or Apply) ran it. */
export type RunState = 'waiting' | 'running' | 'done' | 'failed' | 'conflict' | 'skipped' | 'refused';

export interface RunStepView {
  readonly title: string | null;
  readonly words: readonly string[];
  readonly state: RunState;
  /** "0.3 s · exit 0", or why it was skipped or refused. */
  readonly detail: string | null;
  /** Git's last lines of output, when there were any. */
  readonly output: string | null;
}

/**
 * The dry run and Apply, as the page shows them (mockups review-running.html; review-result.html).
 * Text only, every string through `visible`; files by index, the host keeps the paths.
 */
/** A piece of a difference's sentence: words, or git data (a path, a ref, a short id) drawn in the editor font. */
export interface DifferencePart { readonly text: string; readonly data: boolean }

export interface DryRunView {
  readonly planId: string;
  readonly nonce: string;
  readonly phase: 'running' | 'done' | 'stopped' | 'refused' | 'failed' | 'applying' | 'differs' | 'drifted' | 'conflictsDiffer' | 'applyFailed';
  readonly title: string;
  readonly status: string;
  readonly tone: 'info' | 'ok' | 'stop';
  /** The banner's paragraphs; the first one is its headline. */
  readonly banner: readonly string[];
  /** Where the copy is, while it is there. */
  readonly copy: string | null;
  /** What git typed by hand in an opened copy is not held by. */
  readonly isolation: string;
  readonly steps: readonly RunStepView[];
  /** What the dry run changed in the copy, against your HEAD: `XY` and path (open, diff with yours). */
  readonly files: readonly { readonly status: string; readonly path: string }[];
  /** The conflicts the dry run stopped on (open in the copy, Mark as Resolved), and which are marked. */
  readonly conflicts: readonly { readonly path: string; readonly resolved: boolean }[];
  /** Apply's added steps and its file writes (the replay), when there are any. */
  readonly alsoRuns: { readonly steps: readonly (readonly string[])[]; readonly files: readonly string[] } | null;
  /** How Apply's result differs from the dry run's, in words; `diff` when both sides are files to compare. */
  readonly differences: readonly { readonly parts: readonly DifferencePart[]; readonly diff: boolean }[];
  readonly debug: string | null;
  readonly can: { readonly apply: boolean; readonly resume: boolean; readonly close: boolean; readonly again: boolean };
}

export type ToReviewPage =
  | { readonly kind: 'plan'; readonly view: PlanView }
  | { readonly kind: 'dryRun'; readonly view: DryRunView }
  /** Progress once Continue was chosen: which step runs, for the polite live region. */
  | { readonly kind: 'status'; readonly planId: string; readonly text: string };

/**
 * `resume`: the conflict is resolved in the copy, go on with the dry run; `close`: Apply's result
 * is read; `again`: the repository moved since the dry run, show the plan for review again.
 */
export const DECISIONS = ['continue', 'cancel', 'dryRun', 'resume', 'close', 'again', 'runHooks'] as const;
export type Decision = (typeof DECISIONS)[number];

export type FromReviewPage =
  | { readonly kind: 'ready' }
  | { readonly kind: 'decide'; readonly planId: string; readonly nonce: string; readonly decision: Decision }
  | { readonly kind: 'openLink'; readonly planId: string; readonly index: number }
  /** REQ-RVW-024: the diff of a file the plan names (`PlanView.files`), by index; the host keeps the paths. */
  | { readonly kind: 'openFile'; readonly planId: string; readonly index: number }
  | { readonly kind: 'copy'; readonly planId: string; readonly step: number }
  /** The copy: open it in a new window, reveal it in the file manager, copy its path. */
  | { readonly kind: 'theCopy'; readonly planId: string; readonly action: CopyAction }
  /**
   * A file of `DryRunView.files` (open in the copy, diff with yours), `conflicts` (open in the copy,
   * mark as resolved) or `differences` (diff with the dry run).
   */
  | { readonly kind: 'file'; readonly planId: string; readonly nonce: string; readonly list: FileList; readonly index: number; readonly action: FileAction }
  | { readonly kind: 'tool'; readonly planId: string; readonly tool: 'copyDebug' | 'console' };

export const FILE_LISTS = ['files', 'conflicts', 'differences'] as const;
export type FileList = (typeof FILE_LISTS)[number];
export const FILE_ACTIONS = ['open', 'diff', 'resolve'] as const;
export type FileAction = (typeof FILE_ACTIONS)[number];

export const COPY_ACTIONS = ['window', 'reveal', 'path'] as const;
export type CopyAction = (typeof COPY_ACTIONS)[number];

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 128;
const isIndex = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 10_000;

/** Whether a message from the page is one this build wrote. Never throws. */
export function isFromReviewPage(raw: unknown): raw is FromReviewPage {
  if (typeof raw !== 'object' || raw === null) return false;
  const value = raw as Record<string, unknown>;
  switch (value.kind) {
    case 'ready':
      return true;
    case 'decide':
      return isId(value.planId) && isId(value.nonce) && (DECISIONS as readonly unknown[]).includes(value.decision);
    case 'openLink':
    case 'openFile':
      return isId(value.planId) && isIndex(value.index);
    case 'copy':
      return isId(value.planId) && isIndex(value.step);
    case 'theCopy':
      return isId(value.planId) && (COPY_ACTIONS as readonly unknown[]).includes(value.action);
    case 'file':
      return isId(value.planId) && isId(value.nonce) && (FILE_LISTS as readonly unknown[]).includes(value.list) && isIndex(value.index) && (FILE_ACTIONS as readonly unknown[]).includes(value.action);
    case 'tool':
      return isId(value.planId) && (value.tool === 'copyDebug' || value.tool === 'console');
    default:
      return false;
  }
}

/**
 * A plan's life on the host. One decision per plan: a second `decide`, or one for a plan that
 * already ran or was cancelled, is refused (null) and logged by the host; so is a dry run the plan
 * does not allow (`dryRunAllowed`). Closing the page's tab is Cancel (the host's dispose).
 */
export type PlanState = 'awaiting' | 'continuing' | 'dryRunning' | 'awaitingApply' | 'applying' | 'cancelled' | 'done';

export function nextState(state: PlanState, decision: Decision, dryRun: boolean, gate: HookGateView['state'] | null = null): PlanState | null {
  switch (state) {
    case 'awaiting':
      if (decision === 'dryRun') return dryRun ? 'dryRunning' : null;
      // REQ-CMT-095: Resume runs the hooks and leaves the plan awaiting; Continue only once they passed.
      if (decision === 'runHooks') return gate === 'pending' ? 'awaiting' : null;
      if (decision === 'continue' && gate !== null && gate !== 'passed') return null;
      // The hooks cannot be stopped part-way, and the commit's wrappers are removed on a cancel: Cancel waits for them.
      if (decision === 'cancel' && gate === 'running') return null;
      // Only Continue and Cancel answer the plan; any other decision is not one for this state.
      return decision === 'continue' ? 'continuing' : decision === 'cancel' ? 'cancelled' : null;
    case 'awaitingApply':
      return decision === 'continue' ? 'applying' : decision === 'cancel' ? 'cancelled' : null;
    default:
      return null;
  }
}

/** A link's label, for the page. */
export function linkLabel(link: Link, render: (m: Message) => string, labels: {
  gitDoc: (command: string) => Message; ourDoc: Message; diff: Message; file: (path: string) => Message; patch: Message; ref: (name: string) => Message;
}): string {
  switch (link.kind) {
    case 'git-doc': return render(labels.gitDoc(link.command));
    case 'our-doc': return render(labels.ourDoc);
    case 'diff': return render(labels.diff);
    case 'file': return render(labels.file(link.path));
    case 'patch': return render(labels.patch);
    case 'ref': return render(labels.ref(link.name));
  }
}
