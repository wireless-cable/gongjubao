import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gitProgress, safeWindow } from '../notify/messages';
import {
  updateArgs, summariseUpdate, updateTitle, changedPaths, pullSkipReason,
  UPDATE_METHODS, UPDATE_TITLES, PULL_ALL_TITLES, type UpdateMethod, type UpdateResult, type SummaryTitles,
} from '../core/sync/update';
import { pullAllArgs, PULL_DEFAULTS, type PullDefault } from '../core/sync/pull';
import { abortOn, stashAll, popStash, keptWhileStopped, openOperation, rebasing, offerKeptStash, resolveRef, stashesBefore, takeStranded } from '../git/operations';
import { incomingMarksOf, markedInTheWay, sayTaken } from '../git/incoming';
import { HEAD, type Revision } from '../core/diff/revision';
import { present } from '../notify/present';
import { ACTIONS } from '../core/notify/notification';
import { read, folderScope } from '../settings';
import { eachBounded, syncJobs } from '../core/workspace/pool';
import { localise } from '../l10n';
import { message } from '../core/l10n/message';
import type { DiffProvider } from '../diff/content';
import type { GitConsole } from '../console/git-console';
import type { Repository, RepositoryManager } from '../repository/manager';
import {
  isRebaseRun, RECORD_ARGS, treesArgs, restoreSteps, unresolvedRows, UNTRACKED_ARGS, trackedArgs, presentArgs, MARKER_ARGS, markerFiles,
  overwrittenUntracked, stashChange, IGNORECASE_ARGS, strandedAutostash, type RepositoryMark,
} from '../core/sync/rebase-run';
import { EXEMPT } from '../core/review/scope';
import { nodeFileSystem } from '../repository/filesystem';
import type { Message } from '../core/l10n/message';
import { conflictedEntries } from '../core/repository/status';
import { continueArgs, CONTINUE_ENV } from '../core/repository/operation';
import { keepBlob } from '../conflicts/operations';
import { autoMerge, discardedBy, editedSinceStop, keepDiscarded } from '../conflicts/discarded';

/** One repository of a pull-with-rebase run (REQ-SYN-014): where it was, and where its pull left it. */
interface RunEntry {
  readonly root: string;
  readonly label: string;
  readonly start: RepositoryMark;
  readonly upstream: string;
  readonly stashes: string;
  /** Holds the start snapshot until the run ends, so no gc takes it; '' when there is no snapshot. */
  readonly hold: string;
  /** Where its pull left it: stopped on a conflict, a rebase git could not start, or done. */
  outcome: 'running' | 'stopped' | 'broken' | 'finished';
  /** Head and trees when its pull ended; null when it stopped, or when they could not be read (`unreadable` says why). */
  finished: { head: string; trees: string } | null;
  unreadable?: string;
  /** `autoMerge` before the pull, or before the last Continue: the same tree after it is not the stop's. */
  merged: string | null;
  /** The step it stopped at, and the tree git wrote there; null when that cannot be told. */
  stop?: { step: string; tree: string | null };
}

/** A rebase git stopped in, as opposed to a state directory it made and could not finish making (no `head-name`). */
const stoppedRebase = (gitDir: string): boolean => existsSync(join(gitDir, 'rebase-merge', 'head-name')) || existsSync(join(gitDir, 'rebase-apply', 'head-name'));
let holds = 0;

/** What Cancel did: the repositories put back, the ones left alone with the reason, and those where edits made at the stop were discarded. */
export interface CancelledRun { restored: string[]; left: { label: string; reason: string }[]; discarded: string[] }

/**
 * Update Project (REQ-SYN-020…023).
 *
 * One command over every repository, one progress notification, one summary — and the
 * summary is most of the requirement. A partial failure is the case that matters: two
 * roots updated and one not is a state the user has to be told about precisely, because
 * everything looks fine and one repository is not where they think it is.
 */
export class Updater {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly diffs: DiffProvider,
    private readonly console: GitConsole,
    private readonly output: vscode.LogOutputChannel,
  ) {}

  private method(repository: Repository): UpdateMethod {
    const configured = read<string>('updateMethod', folderScope(repository));
    return (UPDATE_METHODS as readonly string[]).includes(configured)
      ? (configured as UpdateMethod)
      : 'branchDefault';
  }

  /** What arrived between two commits, as repository-relative paths. */
  private async arrived(repository: Repository, from: string, to: string): Promise<string[]> {
    if (from === '' || from === to) return [];
    const { records } = await this.repositories.git.records(
      ['diff', '--name-status', '-z', '-M', '--end-of-options', from, to],
      { cwd: repository.root },
    );
    return changedPaths(records);
  }

  /**
   * REQ-SYN-022: a clean tree, and an entry the user can find again.
   *
   * An entry whose ref cannot be found again counts as a failed stash here, unlike in
   * pull and checkout: this is the only one of the three that goes on to run over the
   * *other* roots, so an unnameable entry would be popped after somebody else's.
   */
  private async stash(repository: Repository): Promise<{ ref: string } | string> {
    const { pushed, ref } = await stashAll(this.repositories.git, repository);
    if (pushed.exitCode === 0 && ref) return { ref };
    // Old git can fail after it has made the entry (as Stash and Continue says).
    return localise(pushed.exitCode !== 0 && ref
      ? message('could not stash the working tree: the stash {0} was made all the same and may hold your changes staged; check the stash and the staged files before you update again', ref.slice(0, 12))
      : message('could not stash the working tree'));
  }

  /**
   * One repository, from its own dirty state to its own outcome. Pull All Repositories
   * (REQ-SYN-012) passes its own `git pull` and no stash: a dirty tree is the pull's own
   * `--autostash`, or git's refusal, as with the Pull button.
   */
  private async updateOne(
    repository: Repository,
    signal: AbortSignal,
    pull?: string[],
    args?: string[],
  ): Promise<UpdateResult> {
    const label = repository.identity.label;
    if (pull) {
      const skipped = pullSkipReason(repository.state);
      if (skipped) return { label, root: repository.root, changed: [], skipped };
    } else if (!args) {
      // Its uncommitted changes can be the resolution of an operation the user has open: never stashed from under it.
      const open = await openOperation(this.repositories, repository.root);
      if (open) return { label, root: repository.root, changed: [], skipped: message('skipped: a {0} is in progress', open) };
    }
    const before = await resolveRef(this.repositories.git, repository.root, 'HEAD');
    // REQ-SYN-014: an update that rebases autostashes, as a rebasing pull does, so a Cancel finds the work where git put it.
    // An ignored entry (`--ignored=matching`, for Show Ignored Files) is no change: `stash push` has nothing to take.
    const dirty = !pull && !args && repository.state.status.entries.some((entry) => entry.unstaged !== 'ignored');
    let stashed = dirty ? await this.stash(repository) : null;

    if (typeof stashed === 'string') {
      return { label, root: repository.root, changed: [], error: stashed };
    }

    // REQ-SYN-022 for a pull with `--autostash` (Update Project in rebase mode, Pull All Repositories): git's own
    // autostash, when it could not apply it, is reported as the stash Update Project could not pop was.
    const autostashed = (pull ?? args ?? []).includes('--autostash');
    const marks = incomingMarksOf(repository);
    const listBefore = autostashed || marks.length > 0 ? (await this.repositories.git.textOrNull(RECORD_ARGS.stashes, { cwd: repository.root })) ?? '' : '';
    const run = () => this.repositories.git.run(pull ?? args ?? updateArgs(this.method(repository)), {
      cwd: repository.root,
      intent: 'mutate',
      signal,
    });
    let result = await run();
    // REQ-SYN-043: git refused only because of marked files, so they are set aside, without a question.
    if (!stashed && result.exitCode !== 0 && !result.cancelled && await markedInTheWay(this.repositories.git, repository, result.stderr)
      && await openOperation(this.repositories, repository.root) === null) {
      stashed = await this.stash(repository);
      if (typeof stashed === 'string') return { label, root: repository.root, changed: [], error: stashed };
      result = await run();
    }
    const autostash = (autostashed || marks.length > 0) && !(await takeStranded(this.repositories.git, repository, listBefore))
      ? strandedAutostash(listBefore, (await this.repositories.git.textOrNull(RECORD_ARGS.stashes, { cwd: repository.root })) ?? listBefore)
      : null;
    let stranded: Pick<UpdateResult, 'strandedStash' | 'uncommitted'> = autostash ? { strandedStash: autostash } : {};

    // The work is not lost, and saying exactly where it is is the difference between a
    // recoverable state and a frightening one.
    // `branch.<name>.mergeOptions` can hold `--no-commit`: the update then ends with its merge open.
    if (stashed && await keptWhileStopped(this.repositories, { root: repository.root, sha: stashed.ref, operation: vscode.l10n.t('the update') }, result.exitCode === 0)) {
      const merging = this.repositories.atRoot(repository.root)?.state.operation === 'merge';
      stranded = { strandedStash: stashed.ref, ...(result.exitCode === 0 && merging ? { uncommitted: true as const } : {}) };
    } else if (stashed) {
      const popped = await popStash(this.repositories.git, repository, stashed.ref, marks);
      if (popped.taken?.length) void sayTaken(repository, popped.taken);
      // The stash came back, but not all of it; the entry is kept and the user told what is missing.
      if (popped.kept) void offerKeptStash(this.repositories.git, repository, stashed.ref, popped.kept);
      else if (popped.exitCode !== 0) stranded = { strandedStash: stashed.ref };
    }

    if (result.cancelled && !(stashed && stranded.strandedStash)) return { label, root: repository.root, changed: [], cancelled: true };
    if (result.exitCode !== 0) {
      // REQ-SYN-014: stopped in its rebase, not failed before it began (a half-made rebase is no stop).
      const conflicted = stoppedRebase(repository.gitDir);
      return {
        label, root: repository.root, changed: [], error: result.stderr.trim() || `git exited with ${result.exitCode}`,
        ...(conflicted ? { conflicted: true } : {}), ...stranded,
      };
    }
    const after = await resolveRef(this.repositories.git, repository.root, 'HEAD');
    return { label, root: repository.root, changed: await this.arrived(repository, before, after), ...stranded };
  }

  /** REQ-SYN-012: every repository's `git pull` from its upstream, the Pull button's default, one summary. */
  async pullAll(): Promise<readonly UpdateResult[]> {
    // Each repository's own `pullDefault`, a folder's value included.
    return this.update(undefined, (repository) => {
      const configured = read<string>('pullDefault', folderScope(repository));
      return pullAllArgs((PULL_DEFAULTS as readonly string[]).includes(configured) ? configured as PullDefault : 'rebaseAutostash');
    });
  }

  /** REQ-SYN-014: the pull-with-rebase run whose conflicts are still open, for Continue and Cancel. */
  private run: RunEntry[] | null = null;

  /** REQ-SYN-020: every repository, one operation, aggregate progress. */
  async update(repository?: Repository, pull?: (repository: Repository) => string[]): Promise<readonly UpdateResult[]> {
    // REQ-TW-016: from a repository row this updates *that* repository. From the title bar
    // it still updates every root, which is REQ-SYN-020's fan-out and the default.
    const targets = repository ? [repository] : this.repositories.all;
    if (targets.length === 0) return [];
    // REQ-SYN-014: Update Project in rebase mode autostashes as a rebasing pull does, and both run as one run.
    // Each repository's own `pullDefault` or `updateMethod`, a folder's value included.
    const argsOf = (each: Repository) => !pull && this.method(each) === 'rebase' ? [...updateArgs('rebase'), '--autostash'] : undefined;
    const asRun = targets.some((each) => isRebaseRun(pull?.(each) ?? argsOf(each) ?? []));
    if (asRun && this.run !== null) {
      void safeWindow.showWarningMessage(vscode.l10n.t('A pull with rebase still has conflicts open. Continue it or cancel it first.'));
      return [];
    }
    let run: RunEntry[] = [];
    // REQ-SYN-014: a repository the run cannot put back is not pulled at all, and its row says why.
    const refused = new Map<string, Message>();

    const results = await gitProgress(
      {
        title: pull
          ? vscode.l10n.t('Pull All Repositories')
          : targets.length === 1
            ? localise(updateTitle(targets[0]?.identity.label ?? ''))
            : vscode.l10n.t('Update Project'),
        cancellable: true,
      },
      async (progress, token) => {
        const signal = abortOn(token);
        // For one repository, git's refusal says it. Among several, the others go on.
        const readOnly = targets.length > 1 && vscode.workspace.isTrusted ? targets.filter((each) => !this.repositories.git.trusts(each.root)) : [];
        for (const each of readOnly) refused.set(each.root, message('skipped: the repository is read-only'));
        // REQ-SYN-014: every repository's state, read before any of them starts.
        if (asRun) {
          const recorded = await Promise.all(targets.filter((each) => !refused.has(each.root)).map(async (each) => {
            // An operation of the user's own (a rebase stopped before the run) is never the run's to abort.
            const busy = pullSkipReason(each.state) ?? (rebasing(each.gitDir) ? message('a rebase is in progress') : null);
            if (busy) { refused.set(each.root, busy); return null; }
            const entry = await this.record(each);
            if (typeof entry === 'string') { refused.set(each.root, message('{0}, so the pull could not be undone; it was not pulled', entry)); return null; }
            return entry;
          }));
          run = recorded.filter((entry): entry is RunEntry => entry !== null);
        }

        // REQ-SYN-013: up to `parallelSyncJobs` repositories at once, the worktrees of one repository one after another
        // and a submodule with its superproject (they share refs/stash or refs/remotes: `Repository.store`); `started` counts the ones started.
        let started = 0;
        return eachBounded(targets, syncJobs(read<number>('parallelSyncJobs')), signal, async (repository) => {
          started += 1;
          progress.report({ message: `${repository.identity.label} (${started}/${targets.length})` });
          const skipped = refused.get(repository.root);
          if (skipped) return { label: repository.identity.label, root: repository.root, changed: [], skipped };
          // One repository's throw is its own failed row, not the loss of every other one's summary.
          const result = await this.updateOne(repository, signal, pull?.(repository), argsOf(repository)).catch((error: unknown): UpdateResult => {
            this.output.error(`Update threw for ${repository.identity.label}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
            return { label: repository.identity.label, root: repository.root, changed: [], error: error instanceof Error ? error.message : String(error) };
          });
          // Now, not when the last pull ends: the user can work in this one meanwhile.
          const entry = run.find((each) => each.root === repository.root);
          if (entry) await this.noteStop(entry);
          return result;
        }, (repository) => pull
          // REQ-SYN-012: the ones Cancel stopped are listed, not left out of the summary.
          ? { label: repository.identity.label, root: repository.root, changed: [], cancelled: true }
          // Update Project leaves them out, as its loop's `break` did.
          : undefined, (repository) => repository.store);
      },
    );

    // REQ-SYN-014: where each pull ended, so a Cancel can tell the run's own change from a later one.
    for (const entry of run) await this.settle(entry);

    await this.repositories.rescan();
    await this.report(results, pull ? PULL_ALL_TITLES : UPDATE_TITLES);
    const cancelled = results.some((result) => result.cancelled);
    if (run.some((entry) => entry.outcome === 'stopped' || entry.outcome === 'broken') || (run.length > 0 && cancelled)) {
      this.run = run;
      if (cancelled) await this.cancelRun();
      else void this.showConflicts();
    } else {
      await this.release(run);
    }
    return results;
  }

  private repositoryOf(entry: RunEntry): Repository | undefined {
    return this.repositories.atRoot(entry.root);
  }

  /** Stopped in a rebase this run's pull stopped in (never one the user had: those were not recorded). */
  private ours(entry: RunEntry): boolean {
    const repository = this.repositoryOf(entry);
    return entry.outcome === 'stopped' && repository !== undefined && stoppedRebase(repository.gitDir);
  }

  /**
   * The tree git wrote at the step the rebase is stopped at, read once for each step: after a
   * Continue that did not get further, `AUTO_MERGE` can be from the user's own command. Called only when
   * the pull or Continue of this repository ends; later, at `settle`, the step can be the user's own too.
   */
  private async noteStop(entry: RunEntry): Promise<void> {
    const repository = this.repositoryOf(entry);
    if (!repository || !stoppedRebase(repository.gitDir)) return;
    const at = ['rebase-merge/msgnum', 'rebase-apply/next'].map((file) => join(repository.gitDir, file)).find((file) => existsSync(file));
    const step = at === undefined ? '' : (nodeFileSystem.readFile(at) ?? '').trim();
    if (entry.stop?.step === step) return;
    const tree = await autoMerge(this.repositories.git, entry.root);
    entry.stop = { step, tree: tree === entry.merged ? null : tree };
  }

  /** Where one repository's pull, or its Continue, left it. */
  private async settle(entry: RunEntry): Promise<void> {
    const repository = this.repositoryOf(entry);
    if (repository && rebasing(repository.gitDir)) {
      entry.outcome = stoppedRebase(repository.gitDir) ? 'stopped' : 'broken';
      entry.finished = null;
      return;
    }
    entry.outcome = 'finished';
    const now = await this.mark(entry.root);
    if (typeof now === 'string') { entry.finished = null; entry.unreadable = now; return; }
    entry.finished = { head: now.head, trees: now.trees };
  }

  /**
   * REQ-SYN-014: the state a Cancel compares with and goes back to, or why it cannot be read (no commit; a `stash
   * create` that fails, as with unmerged or intent-to-add entries, is no clean tree).
   */
  private async mark(root: string): Promise<RepositoryMark | string> {
    const git = this.repositories.git;
    const head = (await git.textOrNull(RECORD_ARGS.head, { cwd: root }))?.trim();
    if (!head) return vscode.l10n.t('its HEAD cannot be read');
    const ref = (await git.textOrNull(RECORD_ARGS.ref, { cwd: root }))?.trim() || null;
    // `stash create` writes the snapshot's objects and no ref: no stash entry, nothing in the work changes.
    const created = await git.textOrNull(RECORD_ARGS.snapshot, { cwd: root, intent: 'mutate' });
    if (created === null) return vscode.l10n.t('its uncommitted changes cannot be recorded (git stash create failed)');
    const snapshot = created.trim();
    const trees = snapshot === '' ? '' : ((await git.textOrNull(treesArgs(snapshot), { cwd: root })) ?? '').trim().split('\n').join(' ');
    return { ref, head, snapshot, trees };
  }

  private async record(repository: Repository): Promise<RunEntry | string> {
    const start = await this.mark(repository.root);
    if (typeof start === 'string') return start;
    const git = this.repositories.git;
    const upstream = (await git.textOrNull(RECORD_ARGS.upstream, { cwd: repository.root }))?.trim() ?? '';
    const stashes = (await git.textOrNull(RECORD_ARGS.stashes, { cwd: repository.root })) ?? '';
    // Held by a ref while the run is open, so `gc --prune=now` cannot take it.
    let hold = '';
    if (start.snapshot !== '') {
      holds += 1;
      hold = `refs/gongjubao/run/${Date.now()}-${holds}`;
      if ((await git.textOrNull(['update-ref', hold, start.snapshot], { cwd: repository.root, intent: 'mutate', review: EXEMPT.backupRefs })) === null) {
        return vscode.l10n.t('its uncommitted changes could not be held by a ref');
      }
    }
    // The record, for the user: what Cancel goes back to.
    this.output.info(`${repository.identity.label}: before the pull ${start.ref ?? 'HEAD'} at ${start.head}, upstream ${upstream || '(none)'}, work ${start.snapshot || '(clean)'}${hold ? ` held by ${hold}` : ''}.`);
    return { root: repository.root, label: repository.identity.label, start, upstream, stashes, hold, outcome: 'running', finished: null, merged: await autoMerge(git, repository.root) };
  }

  /** Lets go of the refs that held the start snapshots, each only if it still names its snapshot. */
  private async release(entries: readonly RunEntry[]): Promise<void> {
    for (const entry of entries) {
      if (entry.hold === '') continue;
      await this.repositories.git.textOrNull(['update-ref', '-d', entry.hold, entry.start.snapshot], { cwd: entry.root, intent: 'mutate', review: EXEMPT.backupRefs });
    }
  }

  /** The conflicts of every stopped repository, one line each: unmerged files, then staged files with markers. */
  private async conflictRows(): Promise<string[]> {
    const rows: { label: string; conflicted: string[] }[] = [];
    for (const entry of (this.run ?? []).filter((each) => this.ours(each))) {
      const repository = this.repositoryOf(entry);
      const unmerged = repository ? conflictedEntries(repository.state.status).map((each) => each.path) : [];
      let marked: string[] = [];
      if (unmerged.length === 0) {
        let out = '';
        await this.repositories.git.run(MARKER_ARGS, { cwd: entry.root, onStdout: (chunk) => (out += chunk) });
        marked = markerFiles(out).map((file) => vscode.l10n.t('{0} (still holds conflict markers)', file));
      }
      rows.push({ label: entry.label, conflicted: [...unmerged, ...marked] });
    }
    return unresolvedRows(rows);
  }

  /** REQ-SYN-014: every conflicted repository and file in one message, with what can be done next. */
  private async showConflicts(): Promise<void> {
    const rows = await this.conflictRows();
    const broken = (this.run ?? []).filter((entry) => entry.outcome === 'broken').map((entry) => entry.label);
    const resolve = vscode.l10n.t('Resolve Conflicts…');
    const proceed = vscode.l10n.t('Continue');
    const cancel = vscode.l10n.t('Cancel Pull');
    const parts = [
      ...(rows.length > 0 ? [vscode.l10n.t('The pull stopped on conflicts: {0}. Resolve every conflict, then Continue.', rows.join('; '))] : []),
      ...(broken.length > 0 ? [vscode.l10n.t('git could not start the rebase in {0}.', broken.join(', '))] : []),
      vscode.l10n.t('Cancel Pull puts every repository back where it was.'),
    ];
    const picked = await safeWindow.showWarningMessage(parts.join(' '), ...(rows.length > 0 ? [resolve, proceed] : []), cancel);
    const first = (this.run ?? []).find((entry) => this.ours(entry));
    if (picked === resolve && first) await vscode.commands.executeCommand('gongjubao.resolveConflicts', first.root);
    else if (picked === proceed) await this.continueRun();
    else if (picked === cancel) await this.cancelRun();
  }

  /** REQ-SYN-014: Continue every stopped rebase, and only when no repository holds a conflict. */
  async continueRun(): Promise<'none' | 'blocked' | 'failed' | 'done'> {
    const run = this.run;
    if (!run) {
      void safeWindow.showInformationMessage(vscode.l10n.t('There is no pull with rebase to continue.'));
      return 'none';
    }
    await this.repositories.rescan();
    const rows = await this.conflictRows();
    if (rows.length > 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Continue is unavailable: conflicts are left in {0}.', rows.join('; ')));
      return 'blocked';
    }
    const stopped = run.filter((entry) => this.ours(entry));
    const args = continueArgs('rebase') ?? [];
    const failed: string[] = [];
    await eachBounded(stopped, syncJobs(read<number>('parallelSyncJobs')), new AbortController().signal, async (entry) => {
      // git writes some refusals of a Continue to stdout, not stderr (measured), so both are kept.
      let stdout = '';
      entry.merged = await autoMerge(this.repositories.git, entry.root);
      const repository = this.repositoryOf(entry);
      const before = repository ? await stashesBefore(this.repositories.git, repository) : null;
      const result = await this.repositories.git.run(args, { cwd: entry.root, intent: 'mutate', env: { ...CONTINUE_ENV }, onStdout: (chunk) => (stdout += chunk) });
      // The Continue that ends the rebase is where git puts its autostash back.
      if (repository) await takeStranded(this.repositories.git, repository, before);
      if (result.cancelled) failed.push(`${entry.label}: ${vscode.l10n.t('declined on its review page')}`);
      else if (result.exitCode !== 0) {
        const said = `${result.stderr.trim()}\n${stdout.trim()}`.trim();
        this.output.warn(`${entry.label}: ${said}`);
        failed.push(`${entry.label}: ${(said || `git exited with ${result.exitCode}`).split('\n').filter((line) => line.trim() !== '').slice(-2).join(' ')}`);
      }
      await this.noteStop(entry);
    }, () => undefined, (entry) => this.repositoryOf(entry)?.store ?? entry.root);
    await this.repositories.rescan();
    for (const entry of stopped) await this.settle(entry);
    // A later commit stopped on a conflict of its own: the same list again.
    const again = await this.conflictRows();
    if (again.length > 0) {
      void this.showConflicts();
      return 'blocked';
    }
    // Git refused for a reason that is no conflict; its own words, not an empty list.
    if (run.some((entry) => this.ours(entry))) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Continue failed: {0}. Cancel Pull puts every repository back where it was.', failed.join('; ')));
      return 'failed';
    }
    if (run.some((entry) => entry.outcome === 'broken')) return 'failed';
    this.run = null;
    await this.release(run);
    void safeWindow.showInformationMessage(vscode.l10n.t('The pull finished in every repository.'));
    return 'done';
  }

  /**
   * REQ-SYN-014: put every repository of the run back where it was: abort a stopped rebase, move a finished branch
   * back (its new tip and the work found now held by kept refs first), and apply the recorded work. A repository that
   * is not as the run left it is left alone and named, with the reason.
   */
  async cancelRun(): Promise<CancelledRun> {
    const run = this.run;
    this.run = null;
    const done: CancelledRun = { restored: [], left: [], discarded: [] };
    if (!run) return done;
    const git = this.repositories.git;
    const restored: RunEntry[] = [];
    for (const entry of run) {
      const leave = (reason: string): void => {
        done.left.push({ label: entry.label, reason });
        if (entry.hold) this.output.warn(`${entry.label}: the work it had before the pull is kept by ${entry.hold} (git stash apply --index ${entry.hold}).`);
      };
      const repository = this.repositoryOf(entry);
      if (!repository) { leave(vscode.l10n.t('it is no longer open')); continue; }
      if (rebasing(repository.gitDir)) {
        // Only a rebase this run's pull stopped in (or half made) is aborted.
        if (entry.outcome !== 'stopped' && entry.outcome !== 'broken') { leave(vscode.l10n.t('a rebase this pull did not start is in progress')); continue; }
        // The abort discards what was edited since the stop; the work from before the pull is in git's autostash, not here.
        const found = await discardedBy(git, entry.root, true, entry.start.head);
        if (found === null) { leave(vscode.l10n.t('the edits made since it stopped cannot be read')); continue; }
        const edits = await editedSinceStop(git, entry.root, found, entry.stop?.tree ?? null);
        const failedAt = await keepDiscarded(git, entry.root, edits, `${entry.label}: before Cancel of the pull`, this.output);
        if (failedAt !== null) { leave(vscode.l10n.t('a copy of {0} could not be kept, so its rebase was not aborted', failedAt)); continue; }
        // `rebase --abort` puts the branch back and applies git's own autostash.
        const autostashFile = join(repository.gitDir, 'rebase-merge', 'autostash');
        const autostash = (nodeFileSystem.readFile(autostashFile) ?? '').trim();
        const aborted = await git.run(['rebase', '--abort'], { cwd: entry.root, intent: 'mutate' });
        if (aborted.exitCode !== 0 || aborted.cancelled) {
          // A half-made rebase that cannot be aborted; where git keeps the work is said.
          const why = aborted.stderr.trim().split('\n').slice(-1)[0] || vscode.l10n.t('git rebase --abort did not run');
          leave(autostash
            ? vscode.l10n.t('git rebase --abort failed ({0}); git\'s autostash {1} holds the uncommitted changes (git stash apply {1})', why, autostash.slice(0, 12))
            : vscode.l10n.t('git rebase --abort failed ({0})', why));
          continue;
        }
        if (edits.files.length > 0) done.discarded.push(entry.label);
      } else if (entry.outcome === 'finished' && entry.finished === null) {
        leave(entry.unreadable ?? vscode.l10n.t('its state after the pull cannot be read'));
        continue;
      }
      const now = await this.mark(entry.root);
      if (typeof now === 'string') { leave(now); continue; }
      const plan = restoreSteps(entry.start, entry.outcome === 'finished' ? entry.finished : null, now);
      if ('refused' in plan) { leave(localise(plan.refused)); continue; }
      if (plan.steps.length > 0) {
        // The snapshot must still be there before anything is reset.
        if (entry.start.snapshot !== '' && (await git.textOrNull(presentArgs(entry.start.snapshot), { cwd: entry.root })) === null) {
          leave(vscode.l10n.t('the record of its uncommitted changes ({0}) is gone', entry.start.snapshot.slice(0, 12)));
          continue;
        }
        // `reset --hard` overwrites an untracked file the old commit tracks; such a file is named instead.
        const untracked = await git.textOrNull(UNTRACKED_ARGS, { cwd: entry.root });
        const tracked = await git.textOrNull(trackedArgs(entry.start.head), { cwd: entry.root });
        if (untracked === null || tracked === null) { leave(vscode.l10n.t('its untracked files cannot be read')); continue; }
        const ignoreCase = (await git.textOrNull(IGNORECASE_ARGS, { cwd: entry.root }))?.trim() === 'true';
        const overwritten = overwrittenUntracked(untracked, tracked, ignoreCase);
        if (overwritten.length > 0) {
          leave(vscode.l10n.t('going back would overwrite untracked files: {0}', overwritten.join(', ')));
          continue;
        }
      }
      let ok = true;
      for (const oid of plan.keep) {
        if (!(await keepBlob(git, entry.root, oid, `${entry.label}: Cancel of the pull keeps`, this.output))) { ok = false; break; }
      }
      if (!ok) { leave(vscode.l10n.t('a kept ref could not be written, so nothing was moved')); continue; }
      for (const step of plan.steps) {
        const result = await git.run(step, { cwd: entry.root, intent: 'mutate' });
        if (result.exitCode !== 0 || result.cancelled) { leave(`git ${step[0]}: ${result.stderr.trim() || vscode.l10n.t('did not run')}`); ok = false; break; }
      }
      if (!ok) continue;
      // Git's autostash it could not apply, or an entry somebody added, each in its own words.
      const changed = stashChange(entry.stashes, (await git.textOrNull(RECORD_ARGS.stashes, { cwd: entry.root })) ?? '');
      if (changed) { leave(vscode.l10n.t('it is back, but {0}', localise(changed))); continue; }
      done.restored.push(entry.label);
      restored.push(entry);
    }
    await this.release(restored);
    await this.repositories.rescan();
    const left = done.left.map((each) => `${each.label} (${each.reason})`).join('; ');
    const discarded = done.discarded.join(', ');
    if (discarded !== '') {
      void safeWindow.showWarningMessage(left === ''
        ? vscode.l10n.t('The pull was cancelled: every repository is back where it was. Edits made after it stopped were discarded in {0}; the GongJuBao log names each copy, and each file of which no copy is kept.', discarded)
        : vscode.l10n.t('The pull was cancelled, but these repositories were left as they are: {0}. Edits made after it stopped were discarded in {1}; the GongJuBao log names each copy, and each file of which no copy is kept.', left, discarded));
    } else if (left === '') void safeWindow.showInformationMessage(vscode.l10n.t('The pull was cancelled: every repository is back where it was.'));
    else void safeWindow.showWarningMessage(vscode.l10n.t('The pull was cancelled, but these repositories were left as they are: {0}.', left));
    return done;
  }

  /**
   * REQ-SYN-023: what arrived, per repository, with a diff of it.
   *
   * The native multi-file changes editor rather than a bespoke list: it already shows a
   * file list beside a diff, and it is the same surface the rest of the extension opens
   * comparisons in.
   */
  private async report(all: readonly UpdateResult[], titles: SummaryTitles): Promise<void> {
    // A cancel is the user's choice (more often so with review mode): said once, never as "Update Failed".
    const results = all.filter((result) => !result.cancelled);
    if (results.length === 0) {
      if (all.length > 0) {
        void safeWindow.showInformationMessage(titles === UPDATE_TITLES
          ? vscode.l10n.t('Update Project was cancelled.')
          : vscode.l10n.t('Pull All Repositories was cancelled.'));
      }
      return;
    }
    for (const result of results) {
      if (result.error !== undefined) {
        this.output.warn(`Update failed for ${result.label}: ${result.error}`);
        continue;
      }
      this.output.info(`${result.label}: ${result.changed.length} file(s) arrived.`);
    }

    const withChanges = results.filter((result) => result.changed.length > 0);
    const notification = summariseUpdate(titles === UPDATE_TITLES ? results : all, withChanges.length > 0 ? [ACTIONS.viewCommits] : [], titles);
    const entryId = this.console.lastEntryId;
    if (entryId !== undefined) notification.consoleEntryId = entryId;

    void present(notification, this.console, {
      [ACTIONS.viewCommits.id]: () => void this.showUpdateInfo(withChanges),
    });
  }

  /** One changes editor per repository that received something. */
  private async showUpdateInfo(results: readonly UpdateResult[]): Promise<void> {
    for (const result of results) {
      const before: Revision = { kind: 'commit', rev: 'ORIG_HEAD' };
      await this.diffs.openChanges({
        repositoryRoot: result.root,
        title: localise(updateTitle(result.label)),
        paths: result.changed,
        left: before,
        right: HEAD,
      });
    }
  }
}
