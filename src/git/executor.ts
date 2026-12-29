import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';

/** Whether `path` is a symbolic link (false when it does not exist). */
function isLink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink(); } catch { return false; }
}
import {
  buildEnvironment, baseArgs, pathspecEnvFor, UNTRUSTED_REFUSAL, UNTRUSTED_DRIVERS_UNKNOWN, UNTRUSTED_READ_REFUSAL, UNTRUSTED_WINDOWS_REFUSAL, unanswered, unansweredText, UNTRUSTED_ENV, untrustedAllows, mayRebase, readOnlyRefusal, readsNoRepository,
  DRIVER_QUERY, parseDriverKeys, driverOverrides, driverArguments, untrustedArgs, withAbsolutePath, type Intent,
} from '../core/git/invocation';
import { openAddressAt, redact, redactArgument, redactCommandLine, redactCut } from '../core/git/redact';
import { RepositoryQueue, affects, type Lock } from '../core/git/queue';
import { subcommandAt, subcommandOf } from '../core/review/describe';
import { isWithin } from '../core/workspace/paths';
import { COMMENT_QUERY, commentMarkerRefusal, commentStringFrom } from '../core/commit/message';
import { NulSplitter } from '../core/git/delimited';
import { operationState, throughLock } from './lock-retry';
import { textToChange } from '../repository/filesystem';
import { LOCK_RETRY_MS, STDERR_MAX, continueRefusedOnLock, refusedOnLock } from '../core/git/lock-retry';
import type { Seen } from '../core/review/fingerprint';
import { oneStepPlan, ticketFor, verifySpawn, claim, settle, newLedger, displayStepsLast, DISPLAY_ORDER, type Ledger, type Plan, type PlanStep, type ReviewActions, type ReviewAnswer, type ReviewGate, type Ticket } from '../core/review/plan';
import { addedExecLines, isApplyPlanOf } from '../core/review/apply';
import { isReviewed, type Exemption } from '../core/review/scope';
import { isContinuation, rerootTicket, type Reroot } from '../core/review/sandbox';
import { createNonce } from '../core/log/csp';
import { renderMessage } from '../core/l10n/render';
import { readsSignatures, type SignatureConfig } from '../core/log/signature-trust';

/**
 * Runs `git` and streams its output (REQ-ARC-021, REQ-ARC-023, REQ-ARC-025).
 *
 * History, graph topology, blame and diff content come from the binary rather than from
 * the built-in extension's API, which returns 32 log entries by default and unparsed
 * blame porcelain — neither shaped for a graph (REQ-ARC-021).
 */

/**
 * Review mode: a command in the reviewed set either carries the ticket of a plan the
 * person approved (`ticket`, and which of its spawns this is) or is declared exempt at the call
 * site (`exempt`, counted by `check:architecture`).
 */
export type ReviewOption = { readonly exempt: Exemption } | { readonly ticket: Ticket; readonly step: number };

export type PlannedOptions = Pick<RunOptions, 'env' | 'indexFile'> & { stdin?: string };

/** These three alone, whatever else the caller's object holds: an intent or a ticket is never the caller's to give. */
const plannedOptions = ({ env, indexFile, stdin }: PlannedOptions): PlannedOptions =>
  ({ ...(env !== undefined ? { env } : {}), ...(indexFile !== undefined ? { indexFile } : {}), ...(stdin !== undefined ? { stdin } : {}) });

/** The environment a review page shows and a spawn is checked against: an index of the caller's own is part of it. */
const reviewedEnv = (options: RunOptions): Record<string, string> =>
  ({ ...options.env, ...(options.indexFile ? { GIT_INDEX_FILE: options.indexFile } : {}) });

/** A read of a planned job: stdout, or null when git failed. */
export type PlannedRead = (args: readonly string[], options?: PlannedOptions) => Promise<string | null>;

export interface RunOptions {
  cwd: string;
  intent?: Intent;
  review?: ReviewOption;
  /**
   * Called with each decoded stdout chunk as it arrives; never accumulated here. Returning a
   * promise is backpressure: the stream is paused until it settles, so git blocks on a
   * full pipe instead of output piling up in the host, and the run resolves only after the
   * last chunk's promise has settled. Any other return value is ignored, so
   * `(chunk) => (out += chunk)` stays as it was.
   */
  onStdout?: (chunk: string) => unknown;
  /**
   * Hand `onStdout` at least this many characters at a time, gathering smaller reads until
   * then; the rest comes at close. A consumer that pauses the stream per call otherwise drains
   * the pipe in slivers — the index build saw ~247 000 calls of ~128 B on `large` — so git's
   * writes never fill a read. Off unless asked: a streaming reader such as the Log's first page
   * wants rows as soon as they exist.
   */
  stdoutChunk?: number;
  /**
   * While this run is parked — its stream paused on the consumer's promise — it does not
   * count as foreground work. REQ-PERF-014 holds background work back while the user waits on
   * a command; a parked Log stream is waiting on the user, and counting it would starve the
   * index build for as long as the Log is open. The spawn cap counts spawns per turn, not live
   * children, so a parked child holds no slot there either.
   */
  parkable?: boolean;
  onStderr?: (chunk: string) => void;
  signal?: AbortSignal;
  /**
   * A mutation that waits in its repository's queue (REQ-GIT-024) is told what it waits
   * for, the command running ahead of it (`git <first words>`, redacted), and `null` when its own turn
   * starts. Not called when it starts at once.
   */
  onWait?: (ahead: string | null) => void;
  /**
   * Awaited in the mutation's queue slot, just before git starts, and never for a run that
   * did not start. Commit reads HEAD here, so a command ahead of it that moved HEAD is not taken for its own.
   * `seen`: the changes that the review page of this command named and the user continued with.
   * Cancel does not wait for it: the run ends as cancelled and the queue goes on. So it must only
   * read. A git command of its own ends at Cancel too when it has `signal`, the run's.
   */
  onStart?: (seen?: Seen, signal?: AbortSignal) => Promise<void>;
  /** Set by the queue when this run waited for its turn: how long, for the Git console. */
  waitedMs?: number;
  env?: Record<string, string>;
  /**
   * An index of the caller's own, in place of the repository's. `buildEnvironment` drops `GIT_INDEX_FILE` from `env`
   * whoever sets it, so that the index git works on is never an accident; this option is the one way to say it.
   */
  indexFile?: string;
  /**
   * REQ-LOG-137: the second pass of a signature read, over the commits the user's own keyring
   * answered `E` for: git gets the private keyring (`GNUPGHOME`). Without it a signature read uses
   * the user's own keyring. No effect on any other read.
   */
  privateKeyring?: boolean;
  /** Set by `run` when a signature read stopped waiting for a key build: this read gets no keys at all. */
  withoutSignatureKeys?: boolean;
  /** Written to the child's stdin, for `--pathspec-from-file=-` and `apply`. */
  stdin?: string | Buffer;
  /** Leave the child's stdin open and write nothing to it: a child that reads it waits until it is stopped. */
  holdStdin?: boolean;
  /**
   * Called once when nothing more is asked for this mutation: at once, or after Continue on its review page, and before
   * any wait in the queue. Not called when the page was cancelled, or when the page ran the command itself.
   */
  onApproved?: () => void;
  /**
   * REQ-CNF-053: called when git's process has started, after any review page and any wait in the
   * queue; again for a retry after another program's `index.lock`.
   */
  onSpawn?: () => void;
  /**
   * Stdout as the bytes git wrote, undecoded, for a
   * blob that may not be UTF-8. When set, `onStdout` is not called.
   */
  onStdoutBytes?: (chunk: Buffer) => void;
  /**
   * This invocation asks a question whose "no" arrives as a non-zero exit (REQ-TW-010).
   *
   * `git show :0:<path>` on a file that is not in the index, `rev-parse` on a ref that does
   * not exist, `remote` in a repository with none: each answers by failing, and each is
   * reported in the Git console as `fatal: …`. One is `path 'x' exists on disk, but not in
   * the index`, which is what VS Code's quick diff asks for on **every file opened in a repository**, tracked or not.
   *
   * The command is still reported, because REQ-TW-010 is about the transcript being complete
   * and a console that hides commands is a console nobody can debug with. What changes is
   * that the reader is told the failure was the answer.
   */
  probe?: boolean;
  /**
   * Only for the question where a repository is (`RepositoryManager`), and only with the arguments of `PLACE_QUESTIONS`. It can
   * run also while git runs nothing else there (`leavesAlone`), or one failed answer would be the last. These start no program
   * that the repository names, so there is no list of those programs to ask for first.
   */
  placement?: boolean;
  /**
   * Nobody is waiting for this one (REQ-PERF-014).
   *
   * The log index is the case it exists for: a full walk of a 250 000-commit repository takes
   * a minute; eight of them at once on a workspace of large repositories are five minutes in
   * which every command the *user* asked for competes with background work for the same machine.
   *
   * A background invocation does not start while a foreground one is in flight. It is not
   * cancelled, throttled or given a smaller share: it waits for a gap, which is all a task with
   * no deadline is owed.
   */
  background?: boolean;
}

const PLACES = ['--absolute-git-dir', '--git-common-dir', '--show-toplevel'];
const PLACE_QUESTIONS = new Set([['rev-parse', ...PLACES], ...PLACES.map((each) => ['rev-parse', each]), ['config', '--get', 'core.worktree']].map((args) => JSON.stringify(args)));

/** Whether a run is that question (`RunOptions.placement`). */
const asksPlace = (args: readonly string[], placement: boolean | undefined): boolean =>
  placement === true && PLACE_QUESTIONS.has(JSON.stringify(args));

export interface RunResult {
  exitCode: number;
  /** Redacted, and safe to write to the Git console (REQ-GIT-023). */
  commandLine: string;
  stderr: string;
  cancelled: boolean;
  /** Wall time, for the console's transcript (REQ-TW-010). */
  durationMs: number;
  /** Git had exited, and a process it started still held its output; the run ended without it. */
  heldOpen?: boolean;
  /** Cancelled before git started, or stopped by `onStart`. */
  notStarted?: true;
  /**
   * A cancelled commit's hooks did not stop on SIGINT within `INTERRUPT_GRACE_MS` and were
   * killed, so what a hook was doing (a stash, a rewrite of the working tree) may be half done.
   */
  hooksKilled?: boolean;
}

/**
 * Told about every invocation once it finishes (REQ-TW-010).
 *
 * The console subscribes to this, so logging is not something each call site has to
 * remember: an unlogged command is one the user cannot debug.
 */
interface CommandRecord {
  cwd: string;
  /** See `RunOptions.probe`: a non-zero exit here is an answer, not a failure. */
  probe?: boolean;
  /** Already redacted (REQ-GIT-023). */
  args: readonly string[];
  exitCode: number;
  durationMs: number;
  stderr: string;
  cancelled: boolean;
  /** Run in a dry run's sandbox, on a re-rooted ticket (design §4.3). */
  dryRun?: boolean;
  /** Git had exited, and a process it started still held its output (`OUTPUT_HELD_MS`). */
  heldOpen?: boolean;
  /** The run's number in its `RunEvent`s, when its output was streamed while it ran. */
  run?: number;
}

type CommandObserver = (record: CommandRecord) => void;

/**
 * A mutation while it runs, for the Git console, which until then heard of a command only
 * once it had ended. Only mutations: a read is short, and its stdout is for a parser, not a person.
 * `output` is stderr (git's progress, hook output) and, when no caller reads it, stdout; both redacted
 * (REQ-GIT-023). Its end is the `CommandRecord` that carries the same `run`.
 */
export type RunEvent =
  | { kind: 'queued'; cwd: string; args: readonly string[]; ahead: string }
  | { kind: 'started'; run: number; cwd: string; args: readonly string[]; waitedMs?: number }
  | { kind: 'output'; run: number; stream: 'out' | 'err'; text: string }
  /** It could not start (spawn's `error`): its live entry ends here, as no `CommandRecord` follows. */
  | { kind: 'failed'; run: number; error: string }
  /** Cancelled while it waited in the queue: it never started. */
  | { kind: 'declined'; cwd: string; args: readonly string[] };

/** One count for every executor, as they share the Git console (Scalar's does). */
let runs = 0;

/**
 * Output redacted a line at a time (REQ-GIT-023), so a credential split across two reads
 * is still found, and handed to `emit`. A line is held until it ends (`\n`, or git's `\r` redraw), up
 * to `LINE_MAX`, or until `PARTIAL_LINE_MS` pass with no output: a prompt has no end.
 */
function byLine(emit: (text: string) => void): { push(chunk: string): void; end(): void } {
  let tail = '';
  let quiet: NodeJS.Timeout | undefined;
  // Not the address at the end: what comes next can say that it holds a password.
  const flush = () => {
    quiet = undefined;
    const at = openAddressAt(tail);
    const rest = tail.slice(0, at);
    tail = tail.slice(at);
    if (rest !== '') emit(redact(rest));
  };
  return {
    push(chunk) {
      if (quiet) clearTimeout(quiet);
      quiet = undefined;
      const text = tail + chunk;
      const cut = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1;
      if (cut === 0 && text.length < LINE_MAX) {
        tail = text;
      } else {
        const open = cut === 0 ? openAddressAt(text) : cut;
        // An address longer than a line may be is no address to wait for.
        const done = open === 0 ? text : text.slice(0, open);
        tail = text.slice(done.length);
        emit(open === 0 ? redactCut(done) : redact(done));
      }
      if (tail !== '') {
        quiet = setTimeout(flush, PARTIAL_LINE_MS);
        quiet.unref?.();
      }
    },
    end() {
      if (quiet) clearTimeout(quiet);
      quiet = undefined;
      const rest = tail;
      tail = '';
      if (rest !== '') emit(redactCut(rest));
    },
  };
}
const PARTIAL_LINE_MS = 1000;
const LINE_MAX = 64 * 1024;

/** How long a cancelled commit's hooks get to stop on SIGINT, as after Ctrl+C, before SIGKILL. */
export const INTERRUPT_GRACE_MS = 10_000;

/** Output after git's exit holds a mutation's run at most this long after the exit (`OUTPUT_HELD_MS`). */
export const LATE_OUTPUT_MAX_MS = 5000;

/** How long a cancelled process gets to exit on SIGTERM before SIGKILL. */
const TERM_GRACE_MS = 400;

/**
 * How long after git exits its output may stay open before the run ends without it.
 *
 * Node's `close` waits for every holder of git's stdout and stderr, and a hook that leaves a job in
 * the background (`sleep 20 &`, a daemon that keeps its inherited stdio) holds them after git has
 * exited: the push was done in 14 ms at the command line and "Pushing…" stayed up for as long as
 * the job ran. Everything git wrote is in the pipe by the time it exits, and a ready pipe is read in
 * one turn of the event loop; 1 s is that turn on a host stalled by garbage collection or swapping
 * a hundred times over, and short enough that nobody takes the wait for a hang.
 */
export const OUTPUT_HELD_MS = 1000;

/**
 * How a child process is started. Injectable so the environment, redaction,
 * serialisation and cancellation can be proven at tier 1, which may not spawn git
 * (REQ-TST-001).
 */
type SpawnFn = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: Record<string, string>; windowsHide: boolean; detached: boolean },
) => ChildProcessWithoutNullStreams;

/** How long an untrusted read waits for the list of the repository's drivers before it is refused. */
export const DRIVERS_DEADLINE_MS = 10_000;

/** How long a signature read waits for a key build before it runs without the keys (REQ-LOG-137). */
export const SIGNATURE_KEYS_WAIT_MS = 10_000;

/** `work`, but no longer than until `signal` aborts: work that never ends then holds nothing up. */
async function untilAborted(work: () => Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return work();
  let stop = () => {};
  const aborted = new Promise<void>((resolve) => { stop = resolve; });
  signal.addEventListener('abort', stop, { once: true });
  try {
    await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/**
 * Signal the child's whole process group, not just the child (REQ-ARC-025).
 *
 * Several git subcommands are wrappers that spawn a helper — `ls-remote` over HTTPS runs
 * `git-remote-https`, fetch and push do the same. Signalling only the `git` process
 * leaves that helper alive holding the stdout pipe, so `close` never fires: the run
 * promise never settles and an orphaned process is left behind. Both are exactly what
 * REQ-ARC-025 forbids, and both were observed without a group kill.
 */
function signalTree(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  if (process.platform !== 'win32' && child.pid !== undefined) {
    try {
      // Negative pid addresses the process group created by `detached: true`.
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The group is already gone, or this platform refused it; fall through.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Already exited.
  }
}

/** How a parkable run leaves and rejoins the foreground count. */
interface Parking {
  park(): void;
  unpark(): void;
}

export class GitExecutor {
  private readonly queue = new RepositoryQueue();
  private readonly spawn: SpawnFn;

  private readonly observers: CommandObserver[] = [];
  private readonly watchers: Array<(event: RunEvent) => void> = [];

  private report(record: CommandRecord): void {
    for (const observer of this.observers) {
      try { observer(record); } catch { /* an observer must never break the command it is observing */ }
    }
  }

  /** Told of each mutation as it is queued, starts and writes (`RunEvent`). */
  watch(watcher: (event: RunEvent) => void): { dispose(): void } {
    this.watchers.push(watcher);
    return { dispose: () => { const at = this.watchers.indexOf(watcher); if (at >= 0) this.watchers.splice(at, 1); } };
  }

  private tell(event: RunEvent): void {
    for (const watcher of this.watchers) {
      try { watcher(event); } catch { /* a watcher must never break the command it watches */ }
    }
  }

  /**
   * `trusted`: whether the repository that holds the folder of a run is trusted (REQ-ARC-041). `ownOrNew` is true for a
   * run that needs only the trust of the workspace: see `ownOrNew`.
   *
   * Asked per invocation rather than captured once: trust is granted at runtime, and a
   * value read at activation would still say "untrusted" after the user had said
   * otherwise. Injected so the domain layer stays free of `vscode` (REQ-ARC-020) and so a
   * test can drive both states.
   */
  constructor(
    private executable: string,
    spawnFn: SpawnFn = nodeSpawn as unknown as SpawnFn,
    private readonly trusted: (cwd: string, ownOrNew: boolean) => boolean = () => true,
    /** Review mode, injected as `trusted` is; absent means never on. */
    private readonly reviewer: ReviewActions | undefined,
    /**
     * Whether no git at all starts in an untrusted folder (`FolderTrust.leavesAlone`). `elsewhere`: the arguments name another
     * repository than that of the folder. `place`: the run is a question of `PLACE_QUESTIONS`.
     */
    readonly leavesAlone: (cwd: string, elsewhere: boolean, place?: boolean) => boolean,
  ) {
    this.spawn = spawnFn;
  }

  /** Whether git in `cwd` runs with the repository's own configuration and may change it. */
  trusts(cwd: string, ownOrNew = this.ownOrNew([], cwd)): boolean {
    return this.trusted(cwd, ownOrNew);
  }

  /** The folders that this extension made for itself, besides the sandboxes. */
  private readonly ownFolders = new Set<string>();

  /** `folder` is one that this extension made, until the answer is called: git runs there when the workspace is trusted. */
  ownFolder(folder: string): () => void {
    this.ownFolders.add(folder);
    return () => { this.ownFolders.delete(folder); };
  }

  /** Whether a run reads no repository's configuration (Clone and Init are the ones that write), or runs in a folder of this extension's own. */
  private ownOrNew(args: readonly string[], cwd: string): boolean {
    return readsNoRepository(args) || [...this.sandboxRoots, ...this.ownFolders].some((folder) => isWithin(folder, cwd) && !isLink(folder));
  }

  /**
   * REQ-LOG-137: the extension's own signature keys, for the reads that verify a
   * signature (`readsSignatures`) and no other. `pending` while they are built: such a read waits
   * for them, any other read does not. Null config: nothing added, the read is as it always was.
   */
  private signatureTrust: { pending: Promise<SignatureConfig | null> | null; config: SignatureConfig | null; late?: () => void } = { pending: null, config: null };

  /** Whether a private keyring is built now: only then is a second pass (`privateKeyring`) worth a process. */
  hasPrivateKeyring(): boolean {
    return this.signatureTrust.config?.env.GNUPGHOME !== undefined;
  }

  /**
   * Built once by `SignatureTrust`, and again when its settings change. A failed build is no keys.
   * `late` is called once per build, when a read stops waiting for it (`SIGNATURE_KEYS_WAIT_MS`).
   */
  useSignatureTrust(building: Promise<SignatureConfig | null>, late?: () => void): void {
    const pending = building.catch(() => null);
    let said = false;
    const once = () => { if (!said) { said = true; late?.(); } };
    this.signatureTrust = { pending, config: this.signatureTrust.config, late: once };
    void pending.then((config) => {
      if (this.signatureTrust.pending === pending) this.signatureTrust = { pending: null, config };
    });
  }

  /**
   * A signature read's wait for a build in progress: true once it ends; false when the read's own
   * signal aborts or after `SIGNATURE_KEYS_WAIT_MS` (said once per build), so a build that takes
   * minutes (a slow gpg, a companion that does not answer) never holds the Log.
   */
  private keysReady(keys: Promise<unknown>, signal: AbortSignal | undefined): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (ready: boolean) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', aborted);
        resolve(ready);
      };
      const aborted = () => done(false);
      const timer = setTimeout(() => {
        this.signatureTrust.late?.();
        done(false);
      }, SIGNATURE_KEYS_WAIT_MS);
      if (signal?.aborted) return done(false);
      signal?.addEventListener('abort', aborted, { once: true });
      void keys.then(() => done(true));
    });
  }

  /** The tickets the review page issued through this executor, each with its claim ledger; any other is refused. */
  private readonly issued = new WeakMap<Ticket, Ledger>();

  /**
   * Show a whole plan for review (tier B: an operation that knows its steps up front) and answer
   * the ticket to pass to each step's `run`, or `'cancel'`. With review mode at `none` the ticket
   * is issued without a page, so a feature has one code path. An abort while the page is open is
   * a cancel.
   */
  /**
   * Whether a plan given to `review` now is shown on a page: review mode on, in a trusted
   * workspace. An untrusted one refuses every write at the spawn, so a page would ask about
   * commands that cannot run. A feature builds the page's
   * details (remote URLs, hooks) only when this is true, so at level none it spawns what it did.
   */
  reviewing(cwd: string): boolean {
    return this.trusts(cwd) && this.reviewer !== undefined && this.reviewer.level() !== 'none';
  }

  /** Whether `run` would open a review page for this mutation now. */
  asks(args: readonly string[]): boolean {
    return this.needsReview(args, { cwd: '' }, 'mutate');
  }

  async review(plan: Plan, signal?: AbortSignal): Promise<Ticket | 'cancel'> {
    // REQ-CMT-095: a commit whose hooks run on the page's Resume runs them on a ticket the executor issues.
    const answer = await this.ask(plan, signal, plan.hookGate !== undefined);
    return answer === 'cancel' || 'applied' in answer ? 'cancel' : answer;
  }

  /**
   * The page's answer for `plan`. With `gate`, the page may run the plan itself (a dry run and its
   * Apply) on tickets this executor issues for exactly this plan (`ReviewGate`), and answer
   * with what Apply ran. `check`: the caller's own before git starts, which Apply's run makes in its place.
   */
  private async ask(plan: Plan, signal: AbortSignal | undefined, gate: boolean, check?: Pick<RunOptions, 'onStart' | 'signal'>): Promise<ReviewAnswer> {
    // Checked before any page opens: thrown from the page's Continue (in `ticketFor`), it would
    // leave the page continuing and the operation waiting for ever.
    if (!displayStepsLast(plan)) throw new Error(DISPLAY_ORDER);
    const executable = this.executable;
    if (signal?.aborted) return 'cancel';
    const seen: Seen = new Map();
    const answer = this.reviewer && this.reviewing(plan.repository.root)
      ? await this.reviewer.review(plan, () => executable, signal, gate ? this.gateFor(plan, seen, check) : undefined, seen)
      : ticketFor(plan, () => executable);
    if (answer === 'cancel' || signal?.aborted) return 'cancel';
    if ('applied' in answer) return gate ? answer : 'cancel';
    // A ticket the page ran steps on (`gateFor`, REQ-CMT-095's hooks) keeps its ledger: the claimed steps stay claimed.
    if (!this.issued.has(answer)) this.issued.set(answer, newLedger(answer));
    this.seen.set(answer, seen);
    return answer;
  }

  /** The check of the caller (`onStart`, with its signal) for the first step of a ticket that the page's Apply runs. */
  private readonly checks = new WeakMap<Ticket, Pick<RunOptions, 'onStart' | 'signal'>>();

  /** What the page of each ticket named as changed (`Seen`). */
  private readonly seen = new WeakMap<Ticket, Seen>();

  private gateFor(plan: Plan, seen: Seen, check?: Pick<RunOptions, 'onStart' | 'signal'>): ReviewGate {
    const executable = this.executable;
    const issue = (each: Plan): Ticket => {
      const ticket = ticketFor(each, () => executable);
      this.issued.set(ticket, newLedger(ticket));
      this.seen.set(ticket, seen);
      if (check?.onStart) this.checks.set(ticket, { onStart: check.onStart, ...(check.signal ? { signal: check.signal } : {}) });
      return ticket;
    };
    return { issue: () => issue(plan), issueApply: (applyPlan) => (isApplyPlanOf(plan, applyPlan) ? issue(applyPlan) : null) };
  }

  /**
   * The approved ticket re-rooted into a dry run's sandbox: the same commands, stdin and order,
   * in the sandbox's directories with its environment over theirs, so the dry run asks for no
   * second page. Only for a ticket this executor issued; `null` otherwise, or when a step does not
   * re-root. Its runs are recorded as dry-run runs.
   */
  dryRunTicket(ticket: Ticket, reroots: readonly Reroot[], env: Readonly<Record<string, string>>): Ticket | null {
    if (!this.issued.has(ticket)) return null;
    const derived = rerootTicket(ticket, reroots, env);
    if (derived) {
      this.issued.set(derived, newLedger(derived));
      this.sandboxes.set(derived, { reroots: [...reroots], env: { ...env }, todo: null });
    }
    return derived;
  }

  /** `<storage>/sandbox` of each storage `sandboxStorage` named. */
  private readonly sandboxRoots = new Set<string>();

  /**
   * The storage whose `sandbox/` holds the dry-run sandboxes (the extension's global
   * storage). Not taken when `<storage>/sandbox` is a symbolic link; checked again at each use.
   */
  sandboxStorage(storage: string): boolean {
    const root = resolve(storage, 'sandbox');
    if (isLink(root)) return false;
    this.sandboxRoots.add(root);
    return true;
  }

  /**
   * The dry-run-sandbox exemption covers exactly the two commands that build a sandbox,
   * `config --file <abs …/.git/config> --replace-all <key> <value>` and `update-index --refresh -q`,
   * with the folder (and the config file) really under a sandbox root that is no link, and no git
   * location variable or `core.worktree` in the environment. Anything else is refused.
   */
  private sandboxSetup(args: readonly string[], cwd: string, env: Readonly<Record<string, string>>): boolean {
    const refresh = args.length === 3 && args[0] === 'update-index' && args[1] === '--refresh' && args[2] === '-q';
    const config = args.length === 6 && args[0] === 'config' && args[1] === '--file' && args[3] === '--replace-all'
      && isAbsolute(args[2] as string) && (args[2] as string).endsWith(`${sep}.git${sep}config`);
    if (!refresh && !config) return false;
    const located = Object.entries(env).some(([key, value]) => ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_CONFIG_PARAMETERS'].includes(key)
      || (/^GIT_CONFIG_KEY_\d+$/.test(key) && value.toLowerCase() === 'core.worktree'));
    if (located) return false;
    const real = (path: string): string | null => {
      try { return realpathSync(path); } catch { return null; }
    };
    const roots = [...this.sandboxRoots].filter((root) => !isLink(root)).map(real).filter((root): root is string => root !== null);
    const inside = (path: string) => {
      const at = real(path);
      return at !== null && roots.some((root) => at !== root && isWithin(root, at));
    };
    return inside(cwd) && (!config || inside(args[2] as string));
  }

  /**
   * Where each dry-run ticket's sandbox is, for its continuation, and the copy's rebase todo as the
   * last run on one of its tickets left it.
   */
  private readonly sandboxes = new WeakMap<Ticket, { reroots: readonly Reroot[]; env: Readonly<Record<string, string>>; todo: string | null }>();

  /** The copy's rebase todo now, '' when there is none, and null when it is no regular file or has no end. */
  private static todoIn(reroots: readonly Reroot[]): string | null {
    const tree = reroots[0]?.to;
    if (!tree) return null;
    return textToChange(resolve(tree, '.git', 'rebase-merge', 'git-rebase-todo'));
  }

  /**
   * A ticket for the steps that conclude a stopped dry run (`commit --no-edit`, `<op> --continue`;
   * `isContinuation`), re-rooted into the sandbox of `dry`, a dry-run ticket this executor issued,
   * so concluding the dry run opens no page. `null` for any other ticket or step.
   */
  continuationTicket(dry: Ticket, steps: ReadonlyArray<Pick<PlanStep, 'argv' | 'cwd' | 'env' | 'stdin'>>): Ticket | null {
    const sandbox = this.sandboxes.get(dry);
    if (!sandbox || steps.length === 0 || !steps.every(isContinuation)) return null;
    // `rebase --continue` runs what the copy's todo holds now: not when it gained an `exec` line
    // since git last stopped on one of this dry run's tickets, nor when it cannot be read.
    if (steps.some((step) => step.argv[0] === 'rebase')) {
      const todo = GitExecutor.todoIn(sandbox.reroots);
      if (todo === null || addedExecLines(sandbox.todo, todo).length > 0) return null;
    }
    const own: Ticket = {
      planId: `${dry.planId}:continue:${createNonce()}`,
      steps: steps.length,
      spawns: steps.map((step) => ({ executable: this.executable, argv: [...step.argv], cwd: step.cwd, env: {}, stdin: null })),
    };
    const derived = rerootTicket(own, sandbox.reroots, sandbox.env);
    if (derived) {
      this.issued.set(derived, newLedger(derived));
      this.sandboxes.set(derived, sandbox);
    }
    return derived;
  }

  /** Whether this command needs an approved plan before it runs. Exempt by declaration only. */
  private needsReview(args: readonly string[], options: RunOptions, intent: Intent): boolean {
    if (options.review && 'exempt' in options.review) return false;
    return isReviewed(args, this.reviewer?.level() ?? 'none', intent);
  }

  /** Tier A: a reviewed command with no plan of its own gets a one-command page; `gate` lets that page run it. */
  private reviewOne(args: readonly string[], options: RunOptions, gate = false): Promise<ReviewAnswer> {
    return this.ask(oneStepPlan({
      id: createNonce(),
      executable: this.executable.split(/[\\/]/).pop()?.toLowerCase().startsWith('scalar') ? 'scalar' : 'git',
      argv: args,
      cwd: options.cwd,
      ...(options.env || options.indexFile ? { env: reviewedEnv(options) } : {}),
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      repository: { root: options.cwd, label: options.cwd.split(/[\\/]/).filter(Boolean).pop() ?? options.cwd },
    }), options.signal, gate, options);
  }

  /** Declined on the review page: nothing ran, reported as a cancel, which callers already say nothing about. */
  private declined(args: readonly string[]): RunResult {
    return { ...this.refusal(args, ''), exitCode: 130, cancelled: true, notStarted: true };
  }

  /**
   * The second lock, at the spawn itself: a command with a ticket runs only as approved, once and
   * in order (`claim`); a reviewed command without one does not run at all. Fails closed.
   */
  private reviewRefusal(args: readonly string[], options: RunOptions, intent: Intent): string | null {
    const review = options.review;
    if (review && 'exempt' in review && review.exempt === 'dry-run-sandbox' && !this.sandboxSetup(args, options.cwd, reviewedEnv(options))) {
      return 'Refused: the dry-run sandbox exemption is for a dry run\'s own sandbox only.';
    }
    if (review && 'ticket' in review) {
      const ledger = this.issued.get(review.ticket);
      if (!ledger) return 'Refused: this command carries a review ticket the review page did not issue.';
      const reason = verifySpawn(review.ticket.spawns[review.step], {
        executable: this.executable, argv: args, cwd: options.cwd, env: reviewedEnv(options), stdin: options.stdin,
      }) ?? claim(ledger, review.ticket, review.step);
      return reason ? `Refused: ${renderMessage(reason, (pattern) => pattern, 'en')}` : null;
    }
    return this.needsReview(args, options, intent) ? 'Refused: review mode is on and this command was not reviewed.' : null;
  }

  /** After a ticketed spawn: a failed step opens the recovery, a lock refusal allows the one retry. */
  private settleReview(args: readonly string[], options: RunOptions, result: RunResult): void {
    const review = options.review;
    if (!review || !('ticket' in review)) return;
    const ledger = this.issued.get(review.ticket);
    if (ledger) settle(ledger, review.ticket, review.step, { exitCode: result.exitCode, refusedOnLock: refusedOnLock(args, result.exitCode, result.stderr) || continueRefusedOnLock(args, result.exitCode, result.stderr) });
    // Only a step of git's operation moves the baseline; staging a resolution (Mark as Resolved) does not.
    const sandbox = this.sandboxes.get(review.ticket);
    if (sandbox && args[0] !== 'add') sandbox.todo = GitExecutor.todoIn(sandbox.reroots);
  }

  /** The git this runs, for a cache that must not outlive a change of it. */
  get path(): string {
    return this.executable;
  }

  /**
   * `git.path` changed, so later runs use `executable`; runs already started finish on
   * the old one. Every version a caller needs is asked of git with `--version` when needed.
   */
  retarget(executable: string): void {
    this.executable = executable;
  }

  /** Every git still running, so `dispose` can stop them. */
  private readonly children = new Set<ChildProcessWithoutNullStreams>();
  /** Each running process's command line (redacted), directory, intent and start. */
  private readonly running = new Map<ChildProcessWithoutNullStreams, { argv: string[]; cwd: string; intent: string; startedAt: number; exitedAt?: number }>();

  /** Dump Diagnostics: what git is doing and what is waiting on it. */
  diagnostics(): unknown {
    const now = Date.now();
    return {
      foregroundRuns: this.foreground,
      // How many background runs wait for the foreground, and for how long — not merely that a
      // foreground run exists, which would say "waiting" in every snapshot with nothing waiting.
      backgroundWaiting: this.backgroundWaiting,
      backgroundWaitingMs: this.backgroundWaitingSince === undefined ? null : now - this.backgroundWaitingSince,
      // `exitedMsAgo` set means git has exited and its output's consumer has not finished: the run
      // is waiting on the extension, not on git.
      running: [...this.running.values()].map(({ startedAt, exitedAt, ...each }) => ({
        ...each, ageMs: now - startedAt, exitedMsAgo: exitedAt === undefined ? null : now - exitedAt,
      })),
      queued: this.queue.snapshot(now),
    };
  }

  /**
   * Stop every git still running.
   *
   * Each child is the leader of its own process group (`detached`, so a cancel reaches git's
   * helpers), and a process group does not end with its parent. Observed twice: an extension
   * host that exited mid-fetch left `git fetch` and its transport running, re-parented to the
   * session, until killed by hand. SIGTERM first, and git removes its own lock files on it;
   * then, after the grace, SIGKILL to each group: an askpass git opened for
   * credentials that ignores SIGTERM would otherwise stay on the desktop after the host is gone
   * (measured: a TERM-ignoring askpass outlived `dispose` by its whole 30 s). The host awaits
   * it on deactivate.
   */
  dispose(): Promise<void> {
    const children = [...this.children];
    this.children.clear();
    for (const child of children) signalTree(child, 'SIGTERM');
    if (children.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      setTimeout(() => {
        for (const child of children) signalTree(child, 'SIGKILL');
        resolve();
      }, TERM_GRACE_MS);
    });
  }

  /** REQ-TW-010: every invocation is reported, so nothing runs unlogged. */
  observe(observer: CommandObserver): { dispose(): void } {
    this.observers.push(observer);
    return {
      dispose: () => {
        const index = this.observers.indexOf(observer);
        if (index >= 0) this.observers.splice(index, 1);
      },
    };
  }

  /**
   * Mutating commands are serialised per repository (REQ-GIT-024); reads run freely,
   * because `GIT_OPTIONAL_LOCKS=0` keeps them off `index.lock`.
   */
  run(given: readonly string[], givenOptions: RunOptions): Promise<RunResult> {
    // Review mode: copied at the door, so what is shown, checked and run is what was passed here,
    // whatever the caller does with its array afterwards.
    const args = [...given];
    const options: RunOptions = givenOptions.env ? { ...givenOptions, env: { ...givenOptions.env } } : givenOptions;
    const intent = options.intent ?? 'read';

    // REQ-ARC-041: every mutating command is disabled while the workspace is untrusted.
    // Refused here rather than at each call site, because "every" is a property of the
    // choke point and a promise each caller has to remember is one somebody will not.
    // Staging, applying and checking out all run the repository's own filter drivers.
    const untrusted = this.untrustedRefusal(args, options.cwd, intent, options.placement);
    if (untrusted !== null) return Promise.resolve(this.refusal(args, untrusted));

    // Review mode: asked before the queue, so no repository waits while a person reads.
    if (this.needsReview(args, options, intent) && !(options.review && 'ticket' in options.review)) {
      // Before the queue, so the page may run the command itself (a dry run, then Apply): then its
      // answer is what Apply ran, and nothing runs again here.
      return this.reviewOne(args, options, true).then((answer) => {
        if (answer === 'cancel') return this.declined(args);
        if ('applied' in answer) return { ...answer.applied };
        return this.run(args, { ...options, review: { ticket: answer, step: 0 } });
      });
    }

    if (intent === 'mutate') {
      options.onApproved?.();
      const check = options.review && 'ticket' in options.review && options.review.step === 0 ? this.checks.get(options.review.ticket) : undefined;
      if (check && !options.onStart) return this.queued(args, { ...options, ...check });
      return this.queued(args, options);
    }
    const keys = this.signatureTrust.pending;
    if (keys && !options.withoutSignatureKeys && readsSignatures(args)) {
      return this.keysReady(keys, options.signal).then((ready) => this.run(args, ready ? options : { ...options, withoutSignatureKeys: true }));
    }
    // The listing of the programs would read the repository around the folder; such a run reads none.
    if (!this.trustsRun(args, options.cwd) && !asksPlace(args, options.placement) && !(readsNoRepository(args) && this.leavesAlone(options.cwd, false))) return this.untrustedRead(args, options);
    return this.execute(args, options, intent);
  }

  /**
   * A mutation in its repository's queue (REQ-GIT-024). One cancelled while it still
   * waits ends at once, as cancelled, and never starts; before, it waited for the job ahead to finish
   * (a stalled fetch held a cancelled push for minutes). While it waits, `onWait` says for what.
   */
  private queued(args: readonly string[], options: RunOptions): Promise<RunResult> {
    // Shown as the command ahead and in the diagnostics.
    const label = redact(args.slice(0, 3).join(' '));
    // The head of the queue: the job running, or the one about to.
    const ahead = this.queue.snapshot(Date.now())[options.cwd]?.[0]?.label;
    let started = false;
    const queuedAt = Date.now();
    // Built only for a watcher to be told: most mutations wait for nothing and nobody watches.
    const shownArgs = () => [...baseArgs(this.trustsRun(args, options.cwd)), ...args].map(redactArgument);
    const ran = this.queue.run(options.cwd, () => {
      started = true;
      if (options.signal?.aborted) return Promise.resolve(this.declined(args));
      if (ahead !== undefined) options.onWait?.(null);
      const run = ahead === undefined ? options : { ...options, waitedMs: Date.now() - queuedAt };
      const go = () => throughLock(args, () => this.execute(args, run, 'mutate'), options.signal, () => this.continueState(options.cwd));
      const seen = options.review && 'ticket' in options.review ? this.seen.get(options.review.ticket) : undefined;
      const { onStart } = options;
      // Cancel may come while `onStart` runs: then git does not start, and this job ends without it.
      return onStart ? untilAborted(() => onStart(seen, options.signal), options.signal).then(() => (options.signal?.aborted ? this.declined(args) : go())) : go();
    }, label, affects(args), options.signal);
    // Said after `queue.run`, whose job starts no sooner than the next microtask.
    if (ahead !== undefined) {
      // One string: a secret's flag and its value are two words (`--token x`).
      const named = redact(`git ${ahead}`);
      options.onWait?.(named);
      if (this.watchers.length > 0) this.tell({ kind: 'queued', cwd: options.cwd, args: shownArgs(), ahead: named });
    }
    const signal = options.signal;
    if (!signal) return ran;
    return new Promise<RunResult>((resolve, reject) => {
      const abort = () => {
        if (started) return;
        if (ahead !== undefined && this.watchers.length > 0) this.tell({ kind: 'declined', cwd: options.cwd, args: shownArgs() });
        resolve(this.declined(args));
      };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
      ran.then((result) => { signal.removeEventListener('abort', abort); resolve(result); },
        (error: unknown) => { signal.removeEventListener('abort', abort); reject(error); });
    });
  }

  /** HEAD's commit and the operation's files, which a `--continue` must find unchanged to run again (`throughLock`). */
  private async continueState(cwd: string): Promise<string | null> {
    const ask = async (args: readonly string[]) => {
      let out = '';
      const { exitCode } = await this.spawnNow(['rev-parse', ...args], { cwd, probe: true, onStdout: (chunk) => (out += chunk) }, 'read');
      return { exitCode, out: out.trimEnd() };
    };
    try {
      const gitDir = await ask(['--absolute-git-dir']);
      // The commit, and the branch it is on.
      const head = await ask(['HEAD', '--symbolic-full-name', 'HEAD']);
      if (gitDir.exitCode !== 0 || head.exitCode !== 0) return null;
      const operation = await operationState(gitDir.out, async (name) => {
        const ref = await ask(['--verify', '--quiet', name]);
        // 1 is "no such ref", an answer.
        return ref.exitCode === 0 || ref.exitCode === 1 ? ref.out : null;
      });
      return operation === null ? null : `${head.out}\n${operation}`;
    } catch {
      return null;
    }
  }

  /**
   * One queued job that reads and then mutates: `plan` reads
   * what it needs (`read`, stdout or null on failure) inside this repository's queue slot and
   * answers the one mutation to run, or a result to report instead. A stash's position found by
   * its commit and then dropped in two separate calls left room for another of our own mutations
   * in between; here nothing of ours can run between the read and the write. `after`:
   * what follows the mutation in the same slot, with the same `read` and a `mutate` (another mutation, on a page of its
   * own when it is reviewed, its lock waited out), so a status read after a `stash pop` is the pop's and not a later mutation's.
   * A `plan` that answers a result may use that `mutate` itself; one that answers a mutation must not, as a lock runs it again.
   * `PlannedOptions`: what a command of the job is given on stdin and in its environment, such as an index of its own.
   */
  runPlanned(
    cwd: string,
    label: string,
    plan: (
      read: PlannedRead,
      mutate: (args: readonly string[], options?: PlannedOptions) => Promise<RunResult>,
    ) => Promise<({ args: readonly string[] } & PlannedOptions) | RunResult>,
    after?: (
      result: RunResult,
      read: PlannedRead,
      mutate: (args: readonly string[], options?: PlannedOptions) => Promise<RunResult>,
    ) => Promise<RunResult>,
  ): Promise<RunResult> {
    if (!this.trusts(cwd)) return Promise.resolve(this.refusal([label], this.whyRefused(cwd, UNTRUSTED_REFUSAL)));
    return this.queue.run(cwd, async () => {
      const read: PlannedRead = async (args, given = {}) => {
        // A planned read runs inside the repository's queue slot, where a wait for a signature-key
        // build would hold every other command of that repository; a signature read goes through `run`.
        if (readsSignatures(args)) throw new Error(`runPlanned: a signature read (${args.slice(0, 2).join(' ')}) goes through run, not a plan`);
        if (subcommandOf(args) === 'update-index' && !given.indexFile) throw new Error('runPlanned: update-index as a read is for an index of the caller\'s own (indexFile)');
        let out = '';
        const result = await this.execute(args, { ...plannedOptions(given), cwd, onStdout: (chunk) => (out += chunk) }, 'read');
        return result.exitCode === 0 ? out : null;
      };
      const mutate = async (args: readonly string[], given: PlannedOptions = {}): Promise<RunResult> => {
        const follows: RunOptions = { ...plannedOptions(given), cwd, intent: 'mutate' };
        if (this.needsReview(args, follows, 'mutate')) {
          const answer = await this.reviewOne(args, follows);
          if (answer === 'cancel' || 'applied' in answer) return this.declined(args);
          follows.review = { ticket: answer, step: 0 };
        }
        return throughLock(args, () => this.execute(args, follows, 'mutate'), undefined, () => this.continueState(cwd));
      };
      // Another program's index.lock is waited out as `throughLock`
      // does for a plain mutation, but by running the **whole plan** again, so what it read is read
      // again and a changed index is refused rather than written over; never the mutation alone.
      let approved: { args: readonly string[]; ticket: Ticket } | undefined;
      for (const wait of [...LOCK_RETRY_MS, -1]) {
        const planned = await plan(read, mutate);
        if (!('args' in planned)) return planned;
        const options: RunOptions = { ...plannedOptions(planned), cwd, intent: 'mutate' };
        // Review mode: the command is known only now, inside the queue slot, so a reviewed one is
        // asked here, once: a lock retry that planned the same command reuses the approval.
        // ponytail: the repository's queue waits while the page is open. Of today's planned
        // commands stash is never reviewed, and a partial staging (`apply --cached`) only at level
        // `all`, one command on its own page (no plan can be made of it); a tier B plan that
        // reviews before `runPlanned` removes the wait if that ever matters.
        if (this.needsReview(planned.args, options, 'mutate')) {
          const same = approved && approved.args.length === planned.args.length && approved.args.every((arg, i) => arg === planned.args[i]);
          const answer = same && approved ? approved.ticket : await this.reviewOne(planned.args, options);
          if (answer === 'cancel' || 'applied' in answer) return this.declined(planned.args);
          const ticket = answer;
          approved = { args: [...planned.args], ticket };
          options.review = { ticket, step: 0 };
        }
        const result = await this.execute(planned.args, options, 'mutate');
        if (wait < 0 || !refusedOnLock(planned.args, result.exitCode, result.stderr)) {
          return after ? after(result, read, mutate) : result;
        }
        await new Promise<void>((resolve) => { setTimeout(resolve, wait); });
      }
      throw new Error('unreachable: the last wait returns');
    }, label);
  }

  /**
   * The untrusted gate (REQ-ARC-041), asked in `run` and again at the spawn: every mutation, and every
   * read not on the allow-list (`untrustedAllows`), whatever its intent. Null while trusted.
   *
   * Where `leavesAlone` says so, every read of a repository too: switching off its programs is not enough on Windows, where git
   * opens the paths on other computers that the repository names, and signs in there with the user's account.
   */
  private untrustedRefusal(args: readonly string[], cwd: string, intent: Intent, placement?: boolean): string | null {
    if (this.trustsRun(args, cwd)) return null;
    const elsewhere = args.slice(0, Math.max(0, subcommandAt(args))).some((arg) => /^(?:-C|--git-dir|--work-tree)/.test(arg));
    if (intent !== 'mutate' && !this.ownOrNew(args, cwd) && this.leavesAlone(cwd, elsewhere, asksPlace(args, placement))) {
      return unanswered.has(cwd) ? unansweredText(cwd) : UNTRUSTED_WINDOWS_REFUSAL;
    }
    if (intent !== 'mutate' && untrustedAllows(args)) return null;
    return this.whyRefused(cwd, intent === 'mutate' ? UNTRUSTED_REFUSAL : UNTRUSTED_READ_REFUSAL);
  }

  private trustsRun(args: readonly string[], cwd: string): boolean {
    return this.trusted(cwd, this.ownOrNew(args, cwd));
  }

  /** `restricted` when the whole workspace is not trusted; else the text that names the repository. */
  private whyRefused(cwd: string, restricted: string): string {
    return this.trusted(cwd, true) ? readOnlyRefusal(cwd) : restricted;
  }

  private refusal(args: readonly string[], stderr: string): RunResult {
    return {
      exitCode: 128,
      commandLine: redactCommandLine(this.executable, [...args]),
      stderr,
      cancelled: false,
      durationMs: 0,
    };
  }

  /**
   * The keys that disarm the repository's drivers and configured hooks (`parseDriverKeys`), and whether this git
   * reads them from the environment. Null when they cannot be known: the listing failed, was stopped, or gave a
   * name git cannot be given back.
   *
   * `where`: the read's own options before its subcommand (`-C`, `--git-dir`), so that the repository asked is the
   * repository read.
   *
   * `marker` is a key no repository can know, set through the environment: git before 2.31 does not list it, which
   * answers for the git that runs here, with no second process to ask its version.
   *
   * **Its stdin stays open and silent.** A configuration can include the process's own standard input
   * (`include.path = /dev/stdin`, or a link to it): with an ended stdin the listing sees an empty file, and the read
   * takes what it is given on stdin, such as the text of a working file, as configuration. Held open, that listing
   * never ends and the read is refused at the deadline, by whatever path the input is reached and also when git reads
   * its configuration twice. Where stdin is a socket, as Node makes it, Linux refuses to open it by path and git stops.
   */
  async driverKeys(options: Pick<RunOptions, 'cwd' | 'signal'>, where: readonly string[] = []): Promise<{ keys: string[]; environment: boolean } | null> {
    if (options.signal?.aborted) return null;
    const marker = `filter.gongjubao-${createNonce()}.required`;
    const stopped = new AbortController();
    const stop = () => stopped.abort();
    // An included file can be a named pipe or git's own stdin, and git waits on it for ever.
    const deadline = setTimeout(stop, DRIVERS_DEADLINE_MS);
    options.signal?.addEventListener('abort', stop, { once: true });
    const chunks: Buffer[] = [];
    try {
      const result = await this.execute([...where, ...DRIVER_QUERY], {
        cwd: options.cwd, probe: true, signal: stopped.signal, env: driverOverrides([marker], process.env),
        holdStdin: true, onStdoutBytes: (chunk) => chunks.push(chunk),
      }, 'read');
      // Stopped once git had exited, the run is not `cancelled` and its output may be cut short: no list either.
      // 1 is git config's "no key matched": an answer.
      if (stopped.signal.aborted || (result.exitCode !== 0 && result.exitCode !== 1)) return null;
    } catch {
      return null;
    } finally {
      clearTimeout(deadline);
      options.signal?.removeEventListener('abort', stop);
    }
    const listed = parseDriverKeys(Buffer.concat(chunks));
    return listed && { keys: listed.filter((key) => key !== marker), environment: listed.includes(marker) };
  }

  /**
   * A read while untrusted: every driver and configured hook disarmed, or nothing run. Refusing when the list cannot
   * be had is the fail-closed half: a read that might run a repository's program is not a read.
   *
   * **Asked before every read, never remembered**: the configuration can change while the window is open (an archive
   * unpacked into the folder, a shared folder), and what it includes, and on which condition, only git can say. The
   * price is one more process for each untrusted read.
   *
   * A background read waits for the foreground once, before the listing: the deadline is git's time and not that wait,
   * and nothing holds the read back between the listing and its own start.
   *
   * ponytail: a change between the listing and the read is not seen. Git has no way to read one
   * configuration for both.
   */
  private async untrustedRead(args: readonly string[], options: RunOptions): Promise<RunResult> {
    if (options.background) await this.waitForIdle();
    const drivers = await this.driverKeys(options, args.slice(0, Math.max(0, subcommandAt(args))));
    if (options.signal?.aborted) return this.declined(args);
    const config = drivers && (drivers.environment ? [] : driverArguments(drivers.keys));
    if (!drivers || !config) {
      // In the console too: most callers take a failed read for an empty answer and show no reason.
      const refused = this.refusal(args, UNTRUSTED_DRIVERS_UNKNOWN);
      this.report({ cwd: options.cwd, args: args.map(redactArgument), exitCode: refused.exitCode, durationMs: 0, stderr: refused.stderr, cancelled: false });
      return refused;
    }
    const env = drivers.environment ? driverOverrides(drivers.keys, process.env) : {};
    const disarmed = { ...options, env: { ...options.env, ...env } };
    return options.background ? this.admit([...config, ...args], disarmed, 'read') : this.execute([...config, ...args], disarmed, 'read');
  }

  /**
   * Collect stdout into a string. Only for output known to be small.
   *
   * A non-zero exit is *not* an error here, because every caller is a probe whose empty
   * answer is the answer: `rev-parse` on a ref that does not exist, `for-each-ref` that
   * matches nothing, `remote` in a repository with none. Three adapters each carried a
   * byte-identical private copy of this before it was one method, and a fourth reading
   * of "what does a failed probe return" is how they start disagreeing.
   */
  async text(args: readonly string[], options: RunOptions): Promise<string> {
    let out = '';
    // Every caller of `text` is a probe by the paragraph above, so the console is told so here
    // rather than at each of them; a call site that means something else passes `probe: false`.
    await this.run(args, { probe: true, ...options, onStdout: (chunk) => (out += chunk) });
    return out;
  }

  /**
   * Collect stdout, or `null` when the command failed.
   *
   * `text` answers `''` for a failure because its callers are probes whose empty answer is the
   * answer. These callers are not: an empty string from a stash list or an author lookup that
   * never ran reads as "no stashes" or "no author". The stash and conflict adapters each kept a
   * private copy of this; the rewrite adapter keeps its own, because it logs git's stderr.
   */
  async textOrNull(args: readonly string[], options: RunOptions): Promise<string | null> {
    let out = '';
    const result = await this.run(args, { ...options, onStdout: (chunk) => (out += chunk) });
    return result.exitCode === 0 ? out : null;
  }

  /**
   * The same for NUL-delimited output, split as it arrives (REQ-ARC-023).
   *
   * The result carries the records rather than returning them alone: half the callers
   * need the exit code to tell "nothing matched" from "the command failed", and the two
   * spellings were drifting across nine copies of this loop.
   */
  async records(args: readonly string[], options: RunOptions): Promise<RunResult & { records: string[] }> {
    const splitter = new NulSplitter();
    const records: string[] = [];
    const result = await this.run(args, {
      ...options,
      onStdout: (chunk) => records.push(...splitter.push(chunk)),
    });
    records.push(...splitter.end());
    return { ...result, records };
  }

  /**
   * One `git config --get`, or null when the key is unset.
   *
   * Here rather than in a caller because it was written twice: the commit runner and the
   * commit message editor each carried a byte-identical private copy, and two spellings
   * of one git query are two things to keep in step.
   *
   * **The working directory comes first, and three call sites got that backwards** — the
   * log's `user.email`, blame's `ignoreRevsFile` and Open on Remote's `remote.<name>.url`,
   * each written in a different package. Both parameters are `string`, so the compiler is
   * no help; and a cwd that is really a config key does not fail as a git error but as an
   * `ENOENT` from `spawn`, which rejects the promise rather than returning a result. All
   * three features were broken for users and silent in every gate. If a fourth spelling
   * of this call appears, that is the argument for an options object.
   */
  async configValue(cwd: string, key: string): Promise<string | null> {
    let out = '';
    const result = await this.run(['config', '--get', key], { cwd, onStdout: (chunk) => (out += chunk) });
    return result.exitCode === 0 ? out.trim() : null;
  }

  /** Every value of a multi-valued key, in git's order (`--get-all`); none when it is unset. */
  async configValues(cwd: string, key: string): Promise<string[]> {
    let out = '';
    const result = await this.run(['config', '--get-all', key], { cwd, onStdout: (chunk) => (out += chunk) });
    return result.exitCode === 0 ? out.replace(/\n$/, '').split('\n').map((value) => value.trim()) : [];
  }

  /**
   * This repository's remotes, in git's own order — for the same reason as `configValue`.
   *
   * Fetch, pull, push and checkout each held an identical private copy. They are the four
   * surfaces that pick a remote, and "which remote do we default to" is a decision that
   * has to be one decision.
   */
  async remoteNames(cwd: string): Promise<string[]> {
    const out = await this.text(['remote'], { cwd });
    return out.split('\n').map((line) => line.trim()).filter(Boolean);
  }

  get pending(): boolean {
    return this.queue.busy;
  }

  /**
   * REQ-DIF-119: a repository's lock rose or stayed lower (`RepositoryQueue.onBusy`), keyed by the
   * working directory the commands were queued under, which is the repository's root for every mutating caller.
   * What locks is what this queue holds (`intent: 'mutate'` and `runPlanned`) and can change the index or the
   * working tree (`affects`): a read never enters the queue, and a fetch or a kept ref locks nothing.
   */
  onRepositoryBusy(listener: (root: string, lock: Lock) => void): { dispose(): void } {
    return this.queue.onBusy(listener);
  }

  /** What an GongJuBao write queued or running in `root` can change now, or null. */
  busyAt(root: string): Lock {
    return this.queue.busyAt(root);
  }

  /**
   * How many processes may start in one turn of the event loop (REQ-PERF-013).
   *
   * **`child_process.spawn` is synchronous work on the calling thread** — measured at
   * **4.9 ms** each on the stress workspace, 15 ms worst, around `spawn` itself and not around
   * the command. Ten of them is REQ-PERF-008's whole 50 ms budget.
   *
   * **Two, measured against 8 and 4** (WP-5.37): the worst stall on the
   * stress workspace was 146 / 75 / 52 ms on a first rescan and 77 / 52 / 24 ms on the log, and
   * ten rounds took 19.6 / 19.7 / 19.8 s. The cap limits starts per turn, not processes in
   * flight, and the commands are I/O bound, so two costs 2.5% of wall time and is the only
   * value that keeps every stall under budget.
   */
  private static readonly SPAWNS_PER_TURN = 2;

  /** Processes started in the current turn; reset by the `setImmediate` below. */
  private spawnsThisTurn = 0;

  /** Take this turn's next slot, scheduling the reset when the count leaves zero. */
  private chargeTurn(): void {
    this.spawnsThisTurn += 1;
    // Reset from a `setImmediate` scheduled here rather than from a timer: a waiter can then
    // never be waiting for a reset nobody will do.
    if (this.spawnsThisTurn === 1) setImmediate(() => { this.spawnsThisTurn = 0; });
  }

  /** Hand the thread back until a turn has room, then take its slot. */
  private async waitForTurn(): Promise<void> {
    while (this.spawnsThisTurn >= GitExecutor.SPAWNS_PER_TURN) {
      await new Promise<void>((resolve) => { setImmediate(resolve); });
    }
    this.chargeTurn();
  }

  /**
   * Start the process, waiting for a turn with room only when this one has none
   * (REQ-PERF-013).
   *
   * **Global, because the burst is.** Every caller bounds *itself* — `mapWithConcurrency`
   * holds eight repositories, the log runs one page at a time — and none of them can see the
   * others. Measured on the first rescan of the 61-repository workspace: the refresh's 61
   * processes and the log indexer's first build across the same 61 landed in one turn, about
   * **305 processes** and **353 ms** of blocked host, while every bound involved was being
   * respected. A cap that lives here is the only one that counts what is actually happening.
   *
   * **Under the cap the process still starts in the calling turn, and that is a contract** —
   * a dozen tier-1 tests drive a fake child and emit on its streams on the next line, which
   * only works if `run` has spawned by then. So the check is synchronous and only the callers
   * that find the turn full become asynchronous, which is exactly the set that was the defect.
   */
  /** Foreground commands in flight, and a promise that resolves when the last one ends. */
  private foreground = 0;
  private idle: { promise: Promise<void>; resolve: () => void } | undefined;

  private beganForeground(): void {
    this.foreground += 1;
    if (this.idle) return;
    let resolve!: () => void;
    const promise = new Promise<void>((settle) => { resolve = settle; });
    this.idle = { promise, resolve };
  }

  private endedForeground(): void {
    this.foreground -= 1;
    if (this.foreground > 0 || !this.idle) return;
    this.idle.resolve();
    this.idle = undefined;
  }

  /**
   * Hold a background invocation until nothing the user asked for is running (REQ-PERF-014).
   *
   * **A promise, not a poll.** A background task waiting out a minute of foreground work must
   * cost nothing while it waits, and a loop on `setImmediate` would spend that minute on the
   * thread it is trying to leave alone.
   *
   * It cannot deadlock: every foreground command completes, and the promise is resolved by the
   * last one to finish. It can be *starved*, and that is intended — indexing that never runs
   * because the user never stops working has cost them nothing.
   */
  private async waitForIdle(): Promise<void> {
    if (this.foreground === 0) return;
    this.backgroundWaiting += 1;
    this.backgroundWaitingSince ??= Date.now();
    try {
      while (this.foreground > 0) await this.idle?.promise;
    } finally {
      this.backgroundWaiting -= 1;
      if (this.backgroundWaiting === 0) this.backgroundWaitingSince = undefined;
    }
  }

  /** Background runs waiting for the foreground to go idle, and since when. */
  private backgroundWaiting = 0;
  private backgroundWaitingSince: number | undefined;

  private execute(args: readonly string[], options: RunOptions, intent: Intent): Promise<RunResult> {
    if (options.background) {
      return this.waitForIdle().then(() => this.admit(args, options, intent));
    }
    // **Counted before the process starts, released when it ends**, so a background task
    // cannot slip in between the decision and the spawn.
    this.beganForeground();
    let counted = true;
    const parking = options.parkable ? {
      park: () => { if (counted) { counted = false; this.endedForeground(); } },
      unpark: () => { if (!counted) { counted = true; this.beganForeground(); } },
    } : undefined;
    return this.admit(args, options, intent, parking).finally(() => { if (counted) this.endedForeground(); });
  }

  /**
   * Start it, waiting for a turn with room only when this one has none (REQ-PERF-013).
   *
   * **Under the cap the process still starts in the calling turn, and that is a contract** —
   * a dozen tier-1 tests drive a fake child and emit on its streams on the next line, which
   * only works if `run` has spawned by then.
   */
  private admit(args: readonly string[], options: RunOptions, intent: Intent, parking?: Parking): Promise<RunResult> {
    if (this.spawnsThisTurn >= GitExecutor.SPAWNS_PER_TURN) {
      return this.waitForTurn().then(() => this.spawnNow(args, options, intent, parking));
    }
    this.chargeTurn();
    return this.spawnNow(args, options, intent, parking);
  }

  private spawnNow(args: readonly string[], options: RunOptions, intent: Intent, parking?: Parking): Promise<RunResult> {
    const refused = this.untrustedRefusal(args, options.cwd, intent, options.placement) ?? this.reviewRefusal(args, options, intent);
    if (refused !== null) return Promise.resolve(this.refusal(args, refused));
    const ran = mayRebase(args) ? this.rebaseChild(args, options, intent, parking) : this.spawnChild(args, options, intent, parking);
    return ran.then((result) => {
      this.settleReview(args, options, result);
      return result;
    });
  }

  /**
   * A run that can rebase: not with a comment marker that adds a command to the todo (`commentMarkerRefusal`), read as this
   * run reads it. The marker found goes with the run, because a pull with `submodule.recurse` also rebases submodules, each
   * with a configuration of its own, and an option of git reaches them.
   */
  private async rebaseChild(args: readonly string[], options: RunOptions, intent: Intent, parking?: Parking): Promise<RunResult> {
    let config = '';
    // An included file can be a named pipe, which git waits on for ever.
    const deadline = AbortSignal.timeout(DRIVERS_DEADLINE_MS);
    const read = await this.spawnChild([...args.slice(0, subcommandAt(args)), ...COMMENT_QUERY], {
      cwd: options.cwd, probe: true, onStdout: (chunk) => { config += chunk; },
      ...(options.env ? { env: options.env } : {}), signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
    }, 'read');
    if (options.signal?.aborted) return this.declined(args);
    // 1 is git config's "no such key".
    const refused = commentMarkerRefusal(!deadline.aborted && (read.exitCode === 0 || read.exitCode === 1) ? config : null);
    if (refused) return this.refusal(args, renderMessage(refused, (pattern) => pattern, 'en'));
    return this.spawnChild(['-c', `core.commentString=${commentStringFrom(config)}`, ...args], options, intent, parking);
  }

  private spawnChild(args: readonly string[], options: RunOptions, intent: Intent, parking?: Parking): Promise<RunResult> {
    const trusted = this.trustsRun(args, options.cwd);
    // REQ-LOG-137: not while untrusted, where `gpg.program` and `gpg.ssh.program` are disarmed anyway, and
    // never on a mutation, so no write, hook or signing can get the keys.
    const keys = trusted && intent !== 'mutate' && !options.withoutSignatureKeys && readsSignatures(args) ? this.signatureTrust.config : null;
    const argv = [...baseArgs(trusted), ...(keys?.config ?? []), ...(trusted ? args : untrustedArgs(args))];
    const commandLine = redactCommandLine(this.executable, argv);
    const redactedArgs = argv.map(redactArgument);
    const startedAt = Date.now();

    return new Promise<RunResult>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      const env = buildEnvironment(process.env, intent, { ...pathspecEnvFor(args), ...(options.privateKeyring ? keys?.env : undefined), ...options.env, ...(trusted ? {} : UNTRUSTED_ENV) });
      try {
        child = this.spawn(this.executable, argv, {
          cwd: options.cwd,
          env: {
            ...(trusted ? env : withAbsolutePath(env, process.platform)),
            ...(options.indexFile ? { GIT_INDEX_FILE: options.indexFile } : {}),
          },
          windowsHide: true,
          // Own process group, so cancellation can signal the helpers git spawns.
          detached: process.platform !== 'win32',
        });
      } catch (error) {
        reject(error);
        return;
      }
      this.children.add(child);
      const spawned = child;
      this.running.set(spawned, { argv: redactedArgs, cwd: options.cwd, intent, startedAt });
      // A mutation is followed live; `run` ties its lines to its end.
      const run = intent === 'mutate' && this.watchers.length > 0 ? ++runs : undefined;
      if (run !== undefined) {
        this.tell({ kind: 'started', run, cwd: options.cwd, args: redactedArgs, ...(options.waitedMs !== undefined ? { waitedMs: options.waitedMs } : {}) });
      }
      const ownOutput = run !== undefined && !options.onStdout && !options.onStdoutBytes;
      options.onSpawn?.();
      const forget = () => { this.children.delete(spawned); this.running.delete(spawned); };

      let stderr = '';
      let cancelled = false;
      let killTimer: NodeJS.Timeout | undefined;
      // Git's own exit, and whether the run then ended without what still held its output.
      let exited = false;
      let heldOpen = false;
      let heldTimer: NodeJS.Timeout | undefined;
      // Output that came after git exited: the grace starts again (`letGo`).
      let late = false;
      let closed = false;
      let hooksKilled = false;
      // A commit is interrupted as Ctrl+C does (`cancel`).
      // The review page's gated commit has `-c` settings before `commit`.
      const interrupting = subcommandOf(args) === 'commit';
      let exitedAt = 0;
      const stderrLines = byLine((safe) => {
        if (run !== undefined) this.tell({ kind: 'output', run, stream: 'err', text: safe });
        // Bounded: stderr is an error message, but a broken hook can loop.
        if (stderr.length < STDERR_MAX) stderr += safe;
        options.onStderr?.(safe);
      });
      const stdoutLines = byLine((text) => { if (run !== undefined) this.tell({ kind: 'output', run, stream: 'out', text }); });

      // REQ-ARC-023: decode and hand on each chunk; never build one big string.
      if (!options.onStdoutBytes) child.stdout.setEncoding('utf8');
      // The consumer's promise holds the stream. Its errors are its own to report; here it
      // only decides when reading continues, and `close` waits for the last one. A chunk that
      // still arrives while one is pending — Node can emit one already decoded after `pause`
      // (measured: ~1 % of chunks on `large`) — waits its turn, so a consumer never runs twice
      // at once and chunks stay in order.
      //
      // A consumer whose promise rejects stops the walk: git is killed the way a cancel kills
      // it, and the run rejects with that error, so a failed write cannot end as a success.
      let delivering: Promise<void> = Promise.resolve();
      let waiting = 0;
      let consumerError: unknown;
      const failed = (error: unknown) => {
        if (consumerError === undefined) consumerError = error ?? new Error('onStdout failed');
        cancel();
      };
      const settled = () => {
        waiting -= 1;
        if (waiting === 0) {
          parking?.unpark();
          child.stdout.resume();
        }
      };
      // An error that is thrown and not a rejected promise stops the walk too: in a stream's event nobody catches it.
      const give = (chunk: string): unknown => {
        try {
          return options.onStdout?.(chunk);
        } catch (error) {
          failed(error);
          return undefined;
        }
      };
      const deliverLater = async (chunk: string) => {
        if (!cancelled) {
          const pending = give(chunk);
          if (pending instanceof Promise) await pending.catch(failed);
        }
        settled();
      };
      let gathered: string[] = [];
      let gatheredLength = 0;
      child.stdout.on('data', (chunk: string) => {
        // Cancelled: the rest is drained and dropped, so the stream can end and `close` fire.
        if (cancelled) return;
        // Nobody parses it, so it is the person's: `commit`'s summary line.
        if (exited) late = true;
        if (ownOutput) stdoutLines.push(String(chunk));
        if (options.onStdoutBytes) {
          options.onStdoutBytes(chunk as unknown as Buffer);
          return;
        }
        if (options.stdoutChunk !== undefined) {
          gathered.push(chunk);
          gatheredLength += chunk.length;
          if (gatheredLength < options.stdoutChunk) return;
          chunk = gathered.join('');
          gathered = [];
          gatheredLength = 0;
        }
        hand(chunk);
      });
      const hand = (chunk: string) => {
        if (waiting > 0) {
          waiting += 1;
          delivering = delivering.then(() => deliverLater(chunk));
          return;
        }
        const pending = give(chunk);
        if (!(pending instanceof Promise)) return;
        waiting = 1;
        child.stdout.pause();
        parking?.park();
        delivering = pending.catch(failed).then(settled);
      };

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        // REQ-GIT-023: redacted here, not at the sinks. `redact` was applied to argv only,
        // and stderr reaches the Git console, the clipboard, error notifications and the
        // output channel — five places that would each have had to remember. Git's own
        // messages strip userinfo on 2.55, but a hook is free to print anything, and one
        // echoing `git config --get remote.origin.url` prints the token in full.
        if (exited) late = true;
        stderrLines.push(chunk);
      });

      // What git started may hold its output after it exited; the run ends without it.
      // Not while a consumer holds stdout paused: what git wrote may still be in the pipe, so
      // the stream is let go only once the consumer has caught up (`settled`).
      // For a mutation and for a cancelled read. Any other read is ours to wait for: its consumer wants all of it.
      const holdOn = () => {
        late = false;
        // One turn after the timer, so output already read is handled first (`late`).
        heldTimer = setTimeout(() => setImmediate(letGo), OUTPUT_HELD_MS);
        heldTimer.unref?.();
      };
      const release = () => {
        heldOpen = true;
        child.stdout.resume?.();
        child.stdout.destroy?.();
        child.stderr.destroy?.();
      };
      const letGo = () => {
        if (closed) return;
        // Late output starts the second again, up to `LATE_OUTPUT_MAX_MS` after the exit: a job that keeps
        // writing does not hold the run for ever.
        if ((waiting > 0 || late) && Date.now() - exitedAt < LATE_OUTPUT_MAX_MS) holdOn();
        else release();
      };
      child.on('exit', () => {
        exited = true;
        exitedAt = Date.now();
        const info = this.running.get(spawned);
        if (info) info.exitedAt = Date.now();
        // A cancelled commit's hooks are what Cancel waits for (`INTERRUPT_GRACE_MS`), not let go of.
        // Nobody takes the rest of a cancelled read, so what still holds its pipe is let go too.
        if (intent === 'mutate' ? !(cancelled && interrupting) : cancelled) holdOn();
      });

      // REQ-ARC-025: cancellation kills the child, so no orphan `git` is left behind.
      const cancel = () => {
        if (cancelled) return;
        // Git has already exited, so there is nothing to cancel: its result stands (a push
        // it made is reported as made). Only what still holds its output is let go, at once.
        if (exited && consumerError === undefined) {
          if (heldTimer) clearTimeout(heldTimer);
          // A consumer still holding the stream never sees the rest: not a whole read, so cancelled, and
          // the run ends at `close` without it, with git's exit code.
          if (waiting > 0) cancelled = true;
          release();
          return;
        }
        cancelled = true;
        // A paused stream never ends; resumed, it drains into the handler above and is dropped.
        child.stdout.resume?.();
        // A commit's hooks get Ctrl+C's signal and the time to clean up after it: a hook that stashes
        // or rewrites the working tree and is killed half way leaves it so.
        signalTree(child, interrupting ? 'SIGINT' : 'SIGTERM');
        killTimer = setTimeout(() => {
          if (interrupting && !closed) hooksKilled = true;
          signalTree(child, 'SIGKILL');
        }, interrupting ? INTERRUPT_GRACE_MS : TERM_GRACE_MS);
        killTimer.unref?.();
      };
      if (options.signal?.aborted) cancel();
      else options.signal?.addEventListener('abort', cancel, { once: true });

      const finish = (exitCode: number) => {
        forget();
        if (heldTimer) clearTimeout(heldTimer);
        // A cancelled run's group is still killed after the grace, though git has
        // closed: an askpass that ignores SIGTERM and holds none of git's pipes is in it (measured:
        // it survived a cancel, still prompting). Killing a group that is gone does nothing.
        if (killTimer && !cancelled) clearTimeout(killTimer);
        options.signal?.removeEventListener('abort', cancel);
        const durationMs = Date.now() - startedAt;
        this.report({
          cwd: options.cwd,
          args: redactedArgs,
          exitCode,
          durationMs,
          stderr,
          cancelled,
          ...(options.probe ? { probe: true } : {}),
          ...(options.review && 'ticket' in options.review && options.review.ticket.dryRun ? { dryRun: true } : {}),
          ...(heldOpen ? { heldOpen: true } : {}),
          ...(run !== undefined ? { run } : {}),
        });
        if (consumerError !== undefined) reject(consumerError);
        else resolve({ exitCode, commandLine, stderr, cancelled, durationMs, ...(heldOpen ? { heldOpen } : {}), ...(hooksKilled ? { hooksKilled } : {}) });
      };

      child.on('error', (error) => {
        forget();
        if (killTimer) clearTimeout(killTimer);
        if (heldTimer) clearTimeout(heldTimer);
        stderrLines.end();
        if (run !== undefined) this.tell({ kind: 'failed', run, error: error.message });
        options.signal?.removeEventListener('abort', cancel);
        // Spawn reports a missing working folder as `spawn git ENOENT`, which reads as
        // "git not found" and, rejected, aborted every caller's loop (discovery found nothing in
        // any folder). It is the folder: answered as a failed run that says so.
        const folder = missingFolder(options.cwd);
        if (folder !== null) {
          resolve({ exitCode: 128, commandLine, stderr: folder, cancelled: false, durationMs: Date.now() - startedAt });
          return;
        }
        reject(error);
      });
      // Waits for the consumer's last promise — unless the run was cancelled: a consumer that
      // never settles must not keep a cancel from finishing.
      child.on('close', (code, signal) => {
        closed = true;
        const exitCode = code ?? (signal ? 128 : 1);
        stderrLines.end();
        stdoutLines.end();
        const info = this.running.get(spawned);
        if (info) info.exitedAt ??= Date.now();
        // What was still gathering is the end of the output: delivered before the run ends.
        if (!cancelled && gatheredLength > 0) {
          const rest = gathered.join('');
          gathered = [];
          gatheredLength = 0;
          hand(rest);
        }
        if (cancelled) finish(exitCode);
        else void delivering.then(() => finish(exitCode));
      });

      // EPIPE from a child that exits unread is its result to report, not an uncaught exception.
      child.stdin.on('error', () => undefined);
      if (options.stdin !== undefined) child.stdin.end(options.stdin);
      else if (!options.holdStdin) child.stdin.end();
    });
  }
}

/** Why git cannot run in `cwd`, when the folder is missing or not a directory; else null. */
export function missingFolder(cwd: string): string | null {
  try {
    return statSync(cwd).isDirectory() ? null : `The folder ${cwd} is not a directory, so git was not run there.`;
  } catch {
    return `The folder ${cwd} does not exist, so git was not run there.`;
  }
}
