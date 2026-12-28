import { lstat, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { GitExecutor, ReviewOption, RunResult } from '../git/executor';
import { refuseWhenUntrusted } from '../git/operations';
import type { Message } from '../core/l10n/message';
import {
  CONTENT_READ, FINGERPRINT_READS, OPERATION_PATHS_READ, contentPaths, drift, fingerprintOf, stdinPaths, type Fingerprint,
} from '../core/review/fingerprint';
import type { Plan, PlanStep, Ticket } from '../core/review/plan';
import {
  addedExecLines, applyPlanFor, asRealShows, compareOutcomes, execAddedRefusal, OUTCOME_CONTENT_READ, OUTCOME_READS, outcomeContentPaths, outcomeOf, replayablePath, stagedResolutions, todoUnreadableRefusal,
  type BeforeSteps, type Outcome, type OutcomeDifference,
} from '../core/review/apply';
import {
  parseUnmerged, replayDecision, resultUnreadRefusal, UNMERGED_QUERY, type ConflictPreimage, type RecordedResolution,
} from '../core/review/sandbox';
import { operationFile, textToChange } from '../repository/filesystem';
import { conflictsIn, gitInCopy, readCopy, refused, runInSandbox, type Sandbox } from './sandbox';

/**
 * Review mode: the dry run and Apply after it (design §4.3–4.4).
 *
 * **How steps run is injected** (`Steps`): the review gate issues the tickets, the plan's own
 * for the real repository and one derived from it, re-rooted, for the sandbox, so that no git run
 * here asks for review again and none is exempt by a blanket rule. `plainSteps` runs them without
 * tickets, for review mode off.
 *
 * Pages, at most two ("don't ask again"): the plan's, before the dry run; and, when the dry
 * run resolved a conflict, Apply's plan (`DryRunRecord.applyPlan`), which is the plan with the exact
 * replay steps added. Concluding the stopped dry run in the sandbox runs on the dry run's ticket
 * (`continuationTicket`). The commands the person types in the copy to resolve are their own.
 */
export interface Steps {
  /** Step `index` of the approved plan (or Apply's plan), on the real repository; `stdin` as bytes when the step's input is binary. */
  real(plan: Plan, index: number, stdin?: Buffer): Promise<RunResult>;
  /** Step `index` of the approved plan, in the sandbox. */
  sandbox(plan: Plan, index: number): Promise<RunResult | 'skipped' | 'refused'>;
  /** A step that concludes a stopped dry run in the sandbox (`commit --no-edit`, `<op> --continue`). */
  sandboxExtra(step: PlanStep): Promise<RunResult | 'skipped' | 'refused'>;
}

/** One plan step on the real repository, with its place on the approved ticket when there is one. */
function runReal(git: GitExecutor, step: PlanStep, stdin?: Buffer, review?: ReviewOption): Promise<RunResult> {
  return git.run(step.argv, {
    cwd: step.cwd, intent: 'mutate', ...(step.env ? { env: { ...step.env } } : {}), ...(stdin ? { stdin } : step.stdin ? { stdin: step.stdin.text } : {}),
    ...(review ? { review } : {}),
  });
}

/** One plan step in the sandbox (re-rooted, refused where it would act outside the copy). */
async function runBoxed(git: GitExecutor, sandbox: Sandbox, step: PlanStep, review?: ReviewOption, signal?: AbortSignal): Promise<RunResult | 'skipped' | 'refused'> {
  if (signal?.aborted) return 'refused';
  const ran = await runInSandbox(git, sandbox, {
    argv: step.argv, cwd: step.cwd, network: step.network, ...(step.env ? { env: step.env } : {}), ...(step.stdin ? { stdin: step.stdin.text } : {}),
  }, review, signal);
  return ran.kind === 'ran' ? ran.result : ran.kind;
}

/** Steps run straight through the executor (no review gate): review mode off, and tier 2. */
export function plainSteps(git: GitExecutor, sandbox: Sandbox): Steps {
  return {
    real: (plan, index, stdin) => runReal(git, plan.steps[index] as PlanStep, stdin),
    sandbox: (plan, index) => runBoxed(git, sandbox, plan.steps[index] as PlanStep),
    sandboxExtra: (step) => runBoxed(git, sandbox, step),
  };
}

/**
 * Steps on the ticket the review page issued for the plan (the review gate): on the real repository as
 * approved, and in the sandbox on the same ticket re-rooted (`GitExecutor.dryRunTicket`), so the
 * dry run asks for no second page and the console marks its runs; the dry run's conclusion runs on
 * a continuation of that ticket. `null` when the executor did not issue `ticket` or a step does not
 * re-root: no dry run. For Apply after a resolved dry run, `ticket` is the one for `applyPlan`.
 */
export function ticketedSteps(git: GitExecutor, sandbox: Sandbox, ticket: Ticket, signal?: AbortSignal): Steps | null {
  const dry = git.dryRunTicket(ticket, sandbox.reroots, sandbox.env);
  if (!dry) return null;
  return {
    ...plainSteps(git, sandbox),
    real: (plan, index, stdin) => runReal(git, plan.steps[index] as PlanStep, stdin, { ticket, step: index }),
    sandbox: (plan, index) => runBoxed(git, sandbox, plan.steps[index] as PlanStep, { ticket: dry, step: index }, signal),
    sandboxExtra: async (step) => {
      const own = git.continuationTicket(dry, [step]);
      return own ? runBoxed(git, sandbox, step, { ticket: own, step: 0 }, signal) : 'refused';
    },
  };
}

/** How long the content of the changed files may take to hash: a FIFO in the working tree blocks `hash-object`. */
const CONTENT_READ_MS = 30_000;

/** A read that says whether it succeeded; `allowed` names exit codes that are answers (`rev-parse --quiet` on no HEAD). */
async function readOk(git: GitExecutor, root: string, args: readonly string[], stdin?: string, timeoutMs?: number, allowed: readonly number[] = []): Promise<{ ok: boolean; out: string }> {
  let out = '';
  const result = await git.run(args, {
    cwd: root, onStdout: (chunk) => (out += chunk), ...(stdin !== undefined ? { stdin } : {}),
    ...(timeoutMs !== undefined ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
  });
  return { ok: !result.cancelled && (result.exitCode === 0 || allowed.includes(result.exitCode)), out: result.exitCode === 0 ? out : '' };
}

/** Only regular files are hashed: `hash-object` would block on a FIFO and follow a symbolic link. */
export async function regularFiles(root: string, paths: readonly string[]): Promise<string[]> {
  const kept: string[] = [];
  for (const path of paths) if ((await lstat(join(root, path)).catch(() => null))?.isFile()) kept.push(path);
  return kept;
}

/**
 * The fingerprint, read from a working tree. A read that fails or times out makes it unreadable,
 * which `drift` reports: a repository that could not be read is never taken as unchanged.
 */
export async function takeFingerprint(git: GitExecutor, root: string): Promise<Fingerprint> {
  const [head, refs, index, status, paths] = await Promise.all([
    readOk(git, root, FINGERPRINT_READS.head, undefined, undefined, [1]), readOk(git, root, FINGERPRINT_READS.refs), readOk(git, root, FINGERPRINT_READS.index),
    readOk(git, root, FINGERPRINT_READS.status), readOk(git, root, OPERATION_PATHS_READ),
  ]);
  const operation = paths.out.split('\n').filter((line) => line !== '').map((path) => operationFile(isAbsolute(path) ? path : join(root, path)));
  const changed = await regularFiles(root, contentPaths(fingerprintOf({ head: head.out, refs: refs.out, index: index.out, status: status.out, operation, contents: '' }).status));
  const contents = changed.length > 0 ? await readOk(git, root, CONTENT_READ, stdinPaths(changed), CONTENT_READ_MS) : { ok: true, out: '' };
  const unreadable = ![head, refs, index, status, paths, contents].every((read) => read.ok);
  return fingerprintOf({ head: head.out, refs: refs.out, index: index.out, status: status.out, operation, contents: contents.out, unreadable });
}

/** What a run left in a working tree (Apply's comparison), read with `gitInCopy` in a copy; a failed read marks it unreadable, which compares as different. */
export async function takeOutcome(git: GitExecutor, root: string): Promise<Outcome> {
  const [tree, branch, refs, index, status] = await Promise.all([
    readOk(git, root, OUTCOME_READS.tree, undefined, undefined, [1]), readOk(git, root, OUTCOME_READS.branch, undefined, undefined, [1]),
    readOk(git, root, OUTCOME_READS.refs), readOk(git, root, OUTCOME_READS.index), readOk(git, root, OUTCOME_READS.status),
  ]);
  const reads = { tree: tree.out, branch: branch.out, refs: refs.out, index: index.out, status: status.out };
  const paths = await regularFiles(root, outcomeContentPaths(outcomeOf({ ...reads, contents: '' }).status));
  const contents = paths.length > 0 ? await readOk(git, root, OUTCOME_CONTENT_READ, stdinPaths(paths), CONTENT_READ_MS) : { ok: true, out: '' };
  const unreadable = ![tree, branch, refs, index, status, contents].every((read) => read.ok);
  return outcomeOf({ ...reads, contents: contents.out, paths, unreadable });
}

/** A dry run that stopped on a conflict, waiting for the person to resolve it in the sandbox. */
export interface StoppedDryRun {
  readonly plan: Plan;
  readonly fingerprint: Fingerprint;
  readonly before: BeforeSteps;
  readonly step: number;
  readonly conflicts: readonly ConflictPreimage[];
  /** The rebase todo git left in the copy when it stopped (the approved plan's rest): '' for none, null when it could not be read. */
  readonly todo: string | null;
}

/** What a finished dry run hands Apply. */
export interface DryRunRecord {
  readonly plan: Plan;
  /** The real repository when the dry run began; Apply checks it again first. */
  readonly fingerprint: Fingerprint;
  /** What the dry run left in the sandbox, as the real repository would show it (`asRealShows`). */
  readonly outcome: Outcome;
  /** The conflict it stopped on, as resolved, the steps that concluded it, and each resolved blob's bytes. */
  readonly resolved?: {
    readonly step: number; readonly resolutions: readonly RecordedResolution[]; readonly continueWith: readonly PlanStep[];
    readonly blobs: ReadonlyMap<string, Buffer>;
  };
  /**
   * What Apply runs and is reviewed for: `plan` itself, or after a resolved conflict the plan with
   * the replay steps added (`applyPlanFor`), shown as "Apply will also run" and approved once.
   */
  readonly applyPlan: Plan;
}

export type DryRunResult =
  | { readonly kind: 'done'; readonly record: DryRunRecord }
  | { readonly kind: 'stopped'; readonly stopped: StoppedDryRun }
  | { readonly kind: 'failed'; readonly step: number; readonly result: RunResult | 'refused' }
  /** Not continued, and why, for the page. */
  | { readonly kind: 'refused'; readonly step: number; readonly reason: Message };

/** The copy's rebase todo, '' when there is none, and null when it is no regular file or has no end. */
const readTodo = (sandbox: Sandbox): string | null => textToChange(join(sandbox.tree, '.git', 'rebase-merge', 'git-rebase-todo'));

/**
 * Run the plan in the sandbox from `from` on.
 * ponytail: one stop per dry run (the first conflict, resolved, then the rest must run clean); a
 * rebase that conflicts on two commits fails the dry run at the second. Upgrade path: `resolved` as
 * a list keyed by step, and Apply replaying each in turn.
 */
async function runFrom(git: GitExecutor, sandbox: Sandbox, steps: Steps, plan: Plan, fingerprint: Fingerprint, before: BeforeSteps, from: number, resolved?: DryRunRecord['resolved']): Promise<DryRunResult> {
  for (let index = from; index < plan.steps.length; index += 1) {
    const ran = await steps.sandbox(plan, index);
    if (ran === 'skipped') continue;
    if (ran === 'refused') return { kind: 'failed', step: index, result: 'refused' };
    if (ran.exitCode === 0) continue;
    const conflicts = await conflictsIn(git, sandbox);
    if (conflicts.length > 0 && !resolved) return { kind: 'stopped', stopped: { plan, fingerprint, before, step: index, conflicts, todo: readTodo(sandbox) } };
    return { kind: 'failed', step: index, result: ran };
  }
  const applyPlan = resolved ? applyPlanFor(plan, resolved.step, resolved.resolutions, resolved.blobs, resolved.continueWith) : plan;
  const outcome = asRealShows(await takeOutcome(gitInCopy(git, sandbox), sandbox.tree), before);
  if (outcome.unreadable) throw refused(resultUnreadRefusal());
  return { kind: 'done', record: { plan, fingerprint, outcome, applyPlan, ...(resolved ? { resolved } : {}) } };
}

/** Begin a dry run: the real repository's fingerprint and both working trees as they are, then the plan in the sandbox. */
export async function dryRun(git: GitExecutor, sandbox: Sandbox, steps: Steps, plan: Plan): Promise<DryRunResult> {
  const fingerprint = await takeFingerprint(git, plan.repository.root);
  const [real, copy] = await Promise.all([takeOutcome(git, plan.repository.root), takeOutcome(gitInCopy(git, sandbox), sandbox.tree)]);
  return runFrom(git, sandbox, steps, plan, fingerprint, { real, copy }, 0);
}

/**
 * The person resolved the stopped dry run's conflicts in the sandbox: record each path's
 * resolution from the sandbox's index, run `continueWith` there (e.g. `commit --no-edit`),
 * then the rest of the plan.
 */
export async function resumeDryRun(git: GitExecutor, sandbox: Sandbox, steps: Steps, stopped: StoppedDryRun, continueWith: readonly PlanStep[]): Promise<DryRunResult> {
  const paths = stopped.conflicts.map((each) => each.path);
  // A path that is not listed counts as resolved by its deletion.
  const staged = stagedResolutions(await readCopy(git, sandbox, ['ls-files', '--stage', '-z', '--', ...paths]), paths);
  if ((await conflictsIn(git, sandbox)).length > 0) return { kind: 'stopped', stopped };
  const resolutions = stopped.conflicts.map((preimage) => ({ preimage, resolution: staged.get(preimage.path) as RecordedResolution['resolution'] }));
  // The resolved blobs, read now from the sandbox's store: the real store does not have them
  // (alternates point one way), and Apply's plan holds each by its sha256.
  const blobs = new Map<string, Buffer>();
  for (const { resolution } of resolutions) {
    if ('deleted' in resolution || blobs.has(resolution.oid)) continue;
    const chunks: Buffer[] = [];
    const read = await gitInCopy(git, sandbox).run(['cat-file', 'blob', resolution.oid], { cwd: sandbox.tree, onStdoutBytes: (chunk) => chunks.push(chunk) });
    if (read.exitCode !== 0) return { kind: 'failed', step: stopped.step, result: read };
    blobs.set(resolution.oid, Buffer.concat(chunks));
  }
  // `rebase --continue` runs whatever the copy's todo holds now; an `exec` line the person
  // added there would run a shell command outside the copy.
  if (continueWith.some((step) => step.argv[0] === 'rebase')) {
    const todo = readTodo(sandbox);
    if (todo === null) return { kind: 'refused', step: stopped.step, reason: todoUnreadableRefusal() };
    const added = addedExecLines(stopped.todo, todo);
    if (added.length > 0) return { kind: 'refused', step: stopped.step, reason: execAddedRefusal(added) };
  }
  for (const step of continueWith) {
    const ran = await steps.sandboxExtra(step);
    if (ran === 'refused' || ran === 'skipped' || ran.exitCode !== 0) return { kind: 'failed', step: stopped.step, result: ran === 'skipped' ? 'refused' : ran };
  }
  return runFrom(git, sandbox, steps, stopped.plan, stopped.fingerprint, stopped.before, stopped.step + 1, { step: stopped.step, resolutions, continueWith, blobs });
}

/**
 * `last` (and a failure's `result`) is the last git run Apply made: what the feature that asked for
 * the plan gets back as its command's result.
 */
export type ApplyResult =
  | { readonly kind: 'same'; readonly outcome: Outcome; readonly last: RunResult }
  /** Refused in an untrusted workspace (REQ-ARC-041): Apply writes the working tree. */
  | { readonly kind: 'untrusted' }
  /** The repository moved since the dry run: nothing ran; review again. */
  | { readonly kind: 'drifted'; readonly changes: readonly Message[]; readonly now: Fingerprint }
  /** The real run stopped on other conflicts than the dry run resolved: nothing was replayed. */
  | { readonly kind: 'conflicts-differ'; readonly step: number; readonly message: Message; readonly paths: readonly string[]; readonly result: RunResult }
  | { readonly kind: 'failed'; readonly step: number; readonly result: RunResult; readonly replaying: boolean }
  /** It ran, and ended other than the dry run did. */
  | { readonly kind: 'differs'; readonly differences: readonly OutcomeDifference[]; readonly outcome: Outcome; readonly last: RunResult };

/**
 * Apply: the drift check, the plan re-run on the real repository, the dry run's
 * resolution replayed where the real run stops on the same conflict, and the outcome compared.
 */
export async function applyAfterDryRun(git: GitExecutor, steps: Steps, record: DryRunRecord): Promise<ApplyResult> {
  if (refuseWhenUntrusted('Apply after a dry run', undefined, { git, root: record.plan.repository.root })) return { kind: 'untrusted' };
  const root = record.plan.repository.root;
  const now = await takeFingerprint(git, root);
  const changes = drift(record.fingerprint, now, record.applyPlan);
  if (changes.length > 0) return { kind: 'drifted', changes, now };
  const plan = record.applyPlan;
  let last: RunResult | undefined;
  const run = async (index: number, stdin?: Buffer): Promise<RunResult> => (last = await steps.real(plan, index, stdin));
  for (let index = 0; index < plan.steps.length; index += 1) {
    const result = await run(index);
    const resolved = record.resolved;
    if (resolved?.step !== index) {
      if (result.exitCode !== 0) return { kind: 'failed', step: index, result, replaying: false };
      continue;
    }
    // The step the dry run stopped on: the real run must stop on the very same conflicts (a clean
    // run here is a difference too), and only then do Apply's added steps run.
    const real = result.exitCode === 0 ? [] : parseUnmerged(await git.textOrNull(UNMERGED_QUERY, { cwd: root }) ?? '');
    const decision = replayDecision(resolved.resolutions, real);
    if ('differs' in decision) return { kind: 'conflicts-differ', step: index, message: decision.differs, paths: decision.paths, result };
    const replayed = await replay(git, { ...steps, real: (_plan, at, stdin) => run(at, stdin) }, plan, root, resolved);
    if (replayed) return { kind: 'failed', step: index, result: replayed, replaying: true };
    index += plan.afterDryRun?.count ?? 0;
  }
  const outcome = await takeOutcome(git, root);
  const differences = compareOutcomes(record.outcome, outcome);
  const ran = last as RunResult; // ponytail: a plan has at least one step (oneStepPlan, the builders)
  return differences.length > 0 ? { kind: 'differs', differences, outcome, last: ran } : { kind: 'same', outcome, last: ran };
}

/** Whether a directory above `path` in the working tree is a symbolic link (a write would leave the tree). */
async function linkAbove(root: string, path: string): Promise<boolean> {
  const segments = path.split('/').slice(0, -1);
  for (let depth = 1; depth <= segments.length; depth += 1) {
    const stats = await lstat(join(root, ...segments.slice(0, depth))).catch(() => null);
    if (stats === null) return false;
    if (!stats.isDirectory()) return true;
  }
  return false;
}

/**
 * The replay, as Apply's plan added it (`applyPlanFor`, same order): each resolved blob into the
 * real store, the files written, each path into the index, then the continuation; every git step
 * at its index of Apply's plan, so on Apply's ticket.
 */
async function replay(git: GitExecutor, steps: Steps, plan: Plan, root: string, resolved: NonNullable<DryRunRecord['resolved']>): Promise<RunResult | null> {
  let index = plan.afterDryRun?.from ?? Number.NaN;
  const next = async (stdin?: Buffer) => steps.real(plan, index++, stdin);
  const files: Array<{ file: string; path: string; mode: string; oid: string; bytes: Buffer } | { file: string; path: string; deleted: true }> = [];
  for (const record of resolved.resolutions) {
    const path = record.preimage.path;
    if (!replayablePath(path) || await linkAbove(root, path)) throw new Error(`refused to replay a path outside the working tree: ${path}`);
    const file = join(root, ...path.split('/'));
    if ((await lstat(file).catch(() => null))?.isDirectory()) throw new Error(`refused to replay over a directory: ${path}`);
    if ('deleted' in record.resolution) {
      files.push({ file, path, deleted: true });
      continue;
    }
    const mode = record.resolution.mode;
    if (mode !== '100644' && mode !== '100755' && mode !== '120000') throw new Error(`refused to replay mode ${mode}: ${path}`);
    files.push({ file, path, mode, oid: record.resolution.oid, bytes: resolved.blobs.get(record.resolution.oid) as Buffer });
  }
  for (const each of files) {
    if ('deleted' in each) continue;
    const stored = await next(each.bytes);
    if (stored.exitCode !== 0) return stored;
  }
  // The disk gets each file as git checks it out: through its filters, its encoding and its line ends.
  const disk = new Map<string, Buffer>();
  for (const each of files) {
    if ('deleted' in each || each.mode === '120000') continue;
    const chunks: Buffer[] = [];
    const read = await git.run(['cat-file', '--filters', `--path=${each.path}`, each.oid], { cwd: root, onStdoutBytes: (chunk) => chunks.push(chunk) });
    if (read.exitCode !== 0) return read;
    disk.set(each.path, Buffer.concat(chunks));
  }
  // The file as the resolution says, never through a link: a deletion removes it (a link
  // itself, not what it names); a file is made fresh with its mode, executable for 100755 (the
  // umask applies, as when git checks one out); 120000 is a symbolic link.
  for (const each of files) {
    await rm(each.file, { force: true });
    if ('deleted' in each) continue;
    await mkdir(join(each.file, '..'), { recursive: true });
    if (each.mode === '120000') await symlink(each.bytes, each.file);
    else await writeFile(each.file, disk.get(each.path) as Buffer, { flag: 'wx', mode: each.mode === '100755' ? 0o777 : 0o666 });
  }
  const end = (plan.afterDryRun?.from ?? 0) + (plan.afterDryRun?.count ?? 0);
  while (index < end) {
    const ran = await next();
    if (ran.exitCode !== 0) return ran;
  }
  return null;
}
