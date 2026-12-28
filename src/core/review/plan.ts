/**
 * Review mode: the plan a review page shows, and the checks that what runs is it.
 *
 * Generalises the two plan shapes the extension already has: publish's `PlannedStep[]`
 * (`core/sync/publish.ts`, a kind, its args, where it runs) and the rewrite's
 * `RewritePlan { steps, recovery }` (`core/rewrite/reword.ts`, with stdin and tolerated
 * failures). A plan never leaves the host: the page gets `PlanView` (`protocol.ts`), text only.
 *
 * The guarantee "Continue runs exactly the plan shown" is two checks the executor makes before
 * each spawn, on a `Ticket` the page issued:
 * - `verifySpawn`: the command equals the approved step in executable, argv (byte for byte), cwd,
 *   stdin (by sha256) and environment. It compares at the `run()` layer: the argv and
 *   `options.env` as the feature passed them, before the executor adds its own base settings;
 * - `claim`: each step runs once and in order, and recovery only after a step failed.
 */

import type { Seen } from './fingerprint';
import { createHash } from 'node:crypto';
import { message, type Message } from '../l10n/message';
import { describeCommand, pathsOf, reachesNetwork, type OperationDescription, type OperationId } from './describe';
import type { ReviewLevel } from './scope';

export type StdinKind = 'patch' | 'message' | 'paths' | 'index-info' | 'other';

export interface PlanStep {
  /** The step's heading on the page; a one-command plan uses the plan's title. */
  readonly title?: Message;
  /** For display; the executor keeps the real path, and the ticket checks it. */
  readonly executable: 'git' | 'scalar' | { readonly tool: string };
  /** Exactly what `GitExecutor.run` receives (the executor's own `-c` settings are not part of it). */
  readonly argv: readonly string[];
  readonly cwd: string;
  /** The behaviour-changing environment the feature passes (`GIT_EDITOR`, `GIT_SEQUENCE_EDITOR`, …). */
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: { readonly kind: StdinKind; readonly text: string; readonly bytes: number; readonly sha256: string };
  readonly network: boolean;
  /** A cleanup step whose failure is expected (Add Commits to Remote Branch's `cherry-pick --abort`). */
  readonly tolerateFailure?: boolean;
  /** What git's answer may lead to: a question, a stop, or more steps (a new plan, reviewed again). */
  readonly mayBeFollowedBy?: readonly Followup[];
  /**
   * Shown, never ticketed: a command the operation runs after the reviewed steps that no level
   * reviews (a stash pop), listed so the page names every command. Display-only
   * steps come last; `ticketFor` leaves them out of the ticket, so step indices count the others.
   */
  readonly displayOnly?: boolean;
  /** A sentence under the step's command. */
  readonly note?: Message;
}

export interface Followup {
  readonly when: Message;
  readonly then: 'asks' | 'stops';
}

export interface Touches {
  /** The first `TOUCHES_SHOWN` files, and how many more. */
  readonly files: readonly string[];
  readonly more: number;
  readonly refs: readonly string[];
  readonly remote?: { readonly name: string; readonly url: string };
  /** Anything outside the repository: a clone's target, Scalar's global config. */
  readonly outside?: readonly string[];
  readonly hooks: readonly string[];
  /**
   * The change a rewrite plan's files were made in, its parent (the empty tree for a root commit) and the
   * commit; a file row then opens that change to the file.
   */
  readonly change?: { readonly left: string; readonly right: string };
}

export const TOUCHES_SHOWN = 50;

export interface Plan {
  /** A nonce, the host's key for it. */
  readonly id: string;
  readonly operation: OperationId;
  readonly repository: { readonly root: string; readonly label: string };
  /** One page per repository in a multi-repository loop: "repository 2 of 3". */
  readonly batch?: { readonly index: number; readonly of: number };
  readonly steps: readonly PlanStep[];
  /** Run if a step fails part-way (the rewrite's `recovery`). */
  readonly recovery?: readonly PlanStep[];
  readonly description: OperationDescription;
  readonly touches: Touches;
  /**
   * Apply's plan after a dry run that resolved a conflict (`applyPlanFor`): `steps[from]` up to
   * `from + count` are the steps Apply adds to replay it, which the page shows as "Apply will also run".
   */
  readonly afterDryRun?: {
    readonly from: number;
    readonly count: number;
    /**
     * What Apply writes outside git, in the real working tree, before the added `update-index` steps:
     * each path removed, or made fresh as a file (with its mode) or a symbolic link. Shown with the
     * git steps, so nothing Apply does is unshown.
     */
    readonly files: ReadonlyArray<{ readonly path: string; readonly effect: 'remove' | 'write' | 'link'; readonly mode?: string }>;
  };
  /**
   * REQ-CMT-095: the first `count` steps are a commit's hooks, run by the page on Resume before the
   * person chooses Continue or Cancel; `prepare` writes the message file they read, `message` reads it back.
   */
  readonly hookGate?: {
    readonly count: number;
    prepare(): Promise<void>;
    message(): Promise<string | null>;
    /** Every hook ran and passed (true), or one failed or did not run (false). */
    settled(passed: boolean): void;
  };
}

/** What an approved plan lets the executor run: the steps, then the recovery (index `steps` on). */
export interface Ticket {
  readonly planId: string;
  readonly steps: number;
  readonly spawns: readonly ExpectedSpawn[];
  /** The approved plan's steps re-rooted into a dry run's sandbox (`rerootTicket`): recorded as dry-run runs. */
  readonly dryRun?: true;
}

export interface ExpectedSpawn {
  /** The real executable path, per step (git's or Scalar's). */
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** sha256 of the stdin, hex; null for none. */
  readonly stdin: string | null;
}

/** What the executor is about to spawn, in the same terms. */
export type ActualSpawn = Omit<ExpectedSpawn, 'stdin'> & { readonly stdin: string | Uint8Array | undefined };

/**
 * A git run's result, as the review page hands back the one Apply made (the executor's `RunResult`).
 * It carries no stdout: a feature whose command was applied by the page gets the exit code and
 * stderr only. After a replayed resolution it is the continuation's result (`commit --no-edit`,
 * exit 0), not the conflicting step's.
 */
export interface RunOutcome {
  readonly exitCode: number;
  readonly commandLine: string;
  readonly stderr: string;
  readonly cancelled: boolean;
  readonly durationMs: number;
}

/**
 * What the executor lends the page for one plan when the page may run it itself (a dry run, then
 * Apply): tickets for exactly this plan, and for Apply's plan when it is this plan with only the
 * replay of a dry run's resolution added (`isApplyPlanOf`). Given only for a command asked about
 * before the repository's queue (tier A), where the page's own runs cannot wait on themselves.
 */
export interface ReviewGate {
  issue(): Ticket;
  issueApply(applyPlan: Plan): Ticket | null;
}

/** The page's answer: a ticket to run the plan, a cancel, or what Apply already ran (only with a gate). */
export type ReviewAnswer = Ticket | 'cancel' | { readonly applied: RunOutcome };

/** The review page, as the executor sees it (injected like `trusted`, so core stays free of `vscode`). */
export interface ReviewActions {
  /** `gongjubao.reviewMode`, read at each command: the setting may change at any time. */
  level(): ReviewLevel;
  /**
   * Shows the plan and resolves to a ticket for it, or `'cancel'`; with a `gate`, possibly what a
   * dry run's Apply ran. Never rejects for a decline. An abort of `signal` (the operation's own
   * cancel) closes the page as a cancel. The page adds to `seen` the changes that it named and that the user
   * then continued with.
   */
  review(plan: Plan, executable: (step: PlanStep) => string, signal?: AbortSignal, gate?: ReviewGate, seen?: Seen): Promise<ReviewAnswer>;
}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** The input as shown (decoded) and as checked (the sha256 of the very bytes git will read). */
export function stdinOf(data: string | Uint8Array, kind: StdinKind = 'other'): NonNullable<PlanStep['stdin']> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return { kind, text: typeof data === 'string' ? data : new TextDecoder().decode(data), bytes: bytes.length, sha256: sha256(data) };
}

export const DISPLAY_ORDER = 'A display-only step must come after every reviewed step.';

/** Whether every display-only step comes after every reviewed one, so no ticket index shifts. */
export function displayStepsLast(plan: Plan): boolean {
  const first = plan.steps.findIndex((step) => step.displayOnly === true);
  return first < 0 || plan.steps.slice(first).every((step) => step.displayOnly === true);
}

/** The ticket for an approved plan; `executable` names each step's real program. */
export function ticketFor(plan: Plan, executable: (step: PlanStep) => string): Ticket {
  const spawn = (step: PlanStep): ExpectedSpawn => ({
    executable: executable(step), argv: [...step.argv], cwd: step.cwd, env: { ...(step.env ?? {}) }, stdin: step.stdin?.sha256 ?? null,
  });
  const ticketed = plan.steps.filter((step) => step.displayOnly !== true);
  // Fails closed: a display-only step before a ticketed one would shift every later index.
  // `GitExecutor.review` checks this before any page opens; this is the second lock.
  if (!displayStepsLast(plan)) throw new Error(DISPLAY_ORDER);
  return { planId: plan.id, steps: ticketed.length, spawns: [...ticketed, ...(plan.recovery ?? [])].map(spawn) };
}

/**
 * Why the spawn is not the approved one, or null when it is. Fails closed: anything not equal
 * is a reason, and the executor refuses the spawn on any reason.
 */
export function verifySpawn(expected: ExpectedSpawn | undefined, actual: ActualSpawn): Message | null {
  if (!expected) return message('No reviewed step matches this git command.');
  if (expected.executable !== actual.executable) return message('The executable differs from the reviewed one: {0}', actual.executable);
  if (expected.argv.length !== actual.argv.length || expected.argv.some((arg, index) => arg !== actual.argv[index])) {
    return message('The arguments differ from the reviewed command.');
  }
  if (expected.cwd !== actual.cwd) return message('The folder differs from the reviewed one: {0}', actual.cwd);
  const stdin = actual.stdin === undefined ? null : sha256(actual.stdin);
  if (stdin !== expected.stdin) return message('The input git reads differs from the reviewed one.');
  const keys = new Set([...Object.keys(expected.env), ...Object.keys(actual.env)]);
  for (const key of keys) {
    if (expected.env[key] !== actual.env[key]) return message('The environment differs from the reviewed one: {0}', key);
  }
  return null;
}

/** One ticket's use so far: what was claimed, the last index, whether a step failed, a lock retry allowed. */
export interface Ledger {
  /** The plan the ledger belongs to: a ledger is used with its own ticket only. */
  readonly planId: string;
  readonly claimed: Set<number>;
  last: number;
  failed: boolean;
  /** The index whose run git refused on another program's `index.lock`: it may be claimed once more. */
  retry: number | null;
}

export function newLedger(ticket: Ticket): Ledger {
  return { planId: ticket.planId, claimed: new Set(), last: -1, failed: false, retry: null };
}

/**
 * Claim spawn `index` of a ticket, or say why not. The steps exactly in
 * order (the next one, `last + 1`); the recovery only after a step failed, and in order from
 * whichever comes later of the next index and the first recovery step; the one exception a retry
 * of the same index after git refused on another program's lock.
 */
export function claim(ledger: Ledger, ticket: Ticket, index: number): Message | null {
  if (ledger.planId !== ticket.planId) return message('This review ticket belongs to another plan.');
  if (!Number.isInteger(index) || index < 0 || index >= ticket.spawns.length) return message('No reviewed step matches this git command.');
  const retry = ledger.retry === index && index === ledger.last;
  if (!retry && ledger.claimed.has(index)) return message('This reviewed step has already run.');
  if (index >= ticket.steps) {
    if (!ledger.failed) return message('A recovery step runs only after a step failed.');
    if (!retry && index !== Math.max(ledger.last + 1, ticket.steps)) return message('This reviewed step runs out of order.');
  } else if (!retry && index !== ledger.last + 1) {
    return message('This reviewed step runs out of order.');
  }
  ledger.claimed.add(index);
  ledger.last = index;
  ledger.retry = null;
  return null;
}

/**
 * What the claimed spawn of `index` ended as: an index never claimed, or not
 * the last one, changes nothing; any non-zero exit opens the recovery (a lock that stays taken
 * included: the executor bounds the retries); a lock refusal allows one retry of the same index.
 */
export function settle(ledger: Ledger, ticket: Ticket, index: number, outcome: { exitCode: number; refusedOnLock: boolean }): void {
  if (ledger.planId !== ticket.planId || index !== ledger.last || !ledger.claimed.has(index)) return;
  if (outcome.refusedOnLock) ledger.retry = index;
  if (outcome.exitCode !== 0) ledger.failed = true;
}

/** The paths an argv names after its `--` (every builder puts pathspecs there, ARCHITECTURE §6.2). */
export { pathsOf };

/**
 * Smart Pull and Smart Checkout's last command, shown and never ticketed: the
 * pop of the stash step 1 makes, whose name is known only once it is made. Stash is never reviewed.
 */
export function putBackStep(cwd: string, operation: 'pull' | 'checkout'): PlanStep {
  return {
    title: message('Put your changes back'),
    executable: 'git',
    argv: ['stash', 'pop', '--index', '--end-of-options', '<the stash step 1 makes>'],
    cwd,
    network: false,
    displayOnly: true,
    note: operation === 'pull'
      ? message('Runs after step 2, on the stash step 1 makes. If your changes conflict with the pulled ones, the stash is kept and you are told. A file marked Always Take Incoming takes the pulled version then, and a copy of yours is kept.')
      : message('Runs after step 2, on the stash step 1 makes. If your changes conflict with the checked-out ones, the stash is kept and you are told.'),
  };
}

export function touchesOf(files: readonly string[], rest: Omit<Touches, 'files' | 'more'> = { refs: [], hooks: [] }): Touches {
  return { ...rest, files: files.slice(0, TOUCHES_SHOWN), more: Math.max(0, files.length - TOUCHES_SHOWN) };
}

/** Whether a dry run may be offered: when the sandbox is there, and never for a plan that reaches a remote. */
export function dryRunAllowed(plan: Plan, enabled: boolean): boolean {
  // REQ-CMT-095: a commit whose hooks run on Resume has its hooks run on the repository itself; a dry run runs none.
  return enabled && plan.hookGate === undefined && ![...plan.steps, ...(plan.recovery ?? [])].some((step) => step.network);
}

export interface OneStep {
  readonly id: string;
  readonly executable: PlanStep['executable'];
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string | Uint8Array;
  readonly repository: Plan['repository'];
}

/** Tier A: any write without a plan of its own gets a one-command page built from its argv. */
export function oneStepPlan(input: OneStep): Plan {
  const step: PlanStep = {
    executable: input.executable,
    argv: [...input.argv],
    cwd: input.cwd,
    ...(input.env && Object.keys(input.env).length > 0 ? { env: { ...input.env } } : {}),
    ...(input.stdin !== undefined ? { stdin: stdinOf(input.stdin) } : {}),
    network: reachesNetwork(input.argv),
  };
  return {
    id: input.id,
    operation: 'command',
    repository: input.repository,
    steps: [step],
    description: describeCommand(input.argv),
    touches: touchesOf(pathsOf(input.argv)),
  };
}
