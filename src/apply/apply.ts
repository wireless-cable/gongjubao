import * as vscode from 'vscode';
import {
  MERGE_OPTIONS, mergeArgs, conflictingMergeOptions,
  alreadyMergedProbeArgs, alreadyMergedMessage,
} from '../core/apply/merge';
import {
  REBASE_OPTIONS, rebaseArgs, remoteHeadArgs, rebaseDefault, optionRow, REBASE_PLACEHOLDER, PUBLISHED_REBASE_WARNING, PUBLISHED_REBASE_CHOICES, unavailableReason,
  EDITOR_CANNOT_SHOW_MERGES, editorCannotShowMerges,
  abortRollbackQuestion, ABORT_ROLLBACK_CHOICES, rebaseRollbackArgs,
} from '../core/apply/rebase';
import {
  orderCommitsArgs, ancestryOrderArgs, cherryPickArgs, cherryPickProgress, referenceByDefault, remoteBranchesContainingArgs, pushedToProtected,
  revertArgs, parentsArgs, parseParents, isMergeCommit, mainlineChoices,
} from '../core/apply/pick';
import { localise } from '../l10n';
import { message } from '../core/l10n/message';
import { failureNotification } from '../core/notify/notification';
import { cancellationReport, percentComplete } from '../core/notify/progress';
import { present } from '../notify/present';
import type { GitConsole } from '../console/git-console';
import { isProtected } from '../core/commit/amend';
import { lastLine, progressLines, gitReason } from '../core/git/delimited';
import { parseVersion } from '../core/git/pathspec';
import { cannotDuring, treeIsDirty, submodulePointerStaged } from '../core/rewrite/guard';
import { abortOn, publishedCheck, resolveRepository, lockFiles, offerToRemoveLeftLocks, stashAll, putBackAside, openOperation, readRebaseDirt, runTaking, type SetAside } from '../git/operations';
import { everyChangeMarked } from '../git/incoming';
import { read, protectedBranchPatterns, folderScope } from '../settings';
import type { Repository, RepositoryManager } from '../repository/manager';
import { gitProgress, safeWindow } from '../notify/messages';
import type { Seen } from '../core/review/fingerprint';
import { askEither, askedIn, changedMeanwhile, onOneLine, titled } from '../notify/question';
import type { Asking } from '../core/question';
import { branchNow, guard, refsNow, runUnchanged, unchanged, type Now } from '../commit/files-now';
import type { ReviewOption } from '../git/executor';

/**
 * Merge, rebase, cherry-pick and revert (REQ-APL-001…033).
 *
 * The non-rewriting paths: a merge and a
 * revert add to history, and a rebase here is the ordinary "move my work on top of theirs"
 * rather than the editing WP-4.4 owns.
 *
 * The continue, skip and abort actions are deliberately absent. WP-0.5's in-progress
 * indicator carries them with the verified labels, and the requirements say
 * they must be offered *there*.
 */
/** A repository a multi-repository rebase moved, and where its branch was before (REQ-APL-012). */
interface Rebased {
  readonly root: string;
  readonly label: string;
  readonly before: string;
  readonly after: string;
}

export class ApplyOperations {
  /**
   * The repositories each stopped multi-repository rebase already moved, by the root that
   * stopped and that root's HEAD before it started. Aborting there offers to move them back.
   */
  private readonly rebased = new Map<string, { before: string; succeeded: readonly Rebased[] }>();

  constructor(
    private readonly repositories: RepositoryManager,
    private readonly console: GitConsole,
    /** The rebase editor's plan for `--interactive`; `RewriteOperations.planRebase`. */
    private readonly planRebase?: (
      target: Repository, args: readonly string[], title: string, page?: Asking,
    ) => Promise<{ env: Record<string, string>; dispose: () => void; same: () => Promise<boolean>; review?: ReviewOption } | undefined>,
    /** Whether the rebase editor has a plan open; it then comes to the front. */
    private readonly editorOpen: () => boolean = () => false,
  ) {}

  /** REQ-EDT-054: the one that was named, or the one the user picks — never the first. */
  private target(repository?: Repository): Promise<Repository | undefined> {
    return resolveRepository(this.repositories, repository);
  }

  /** Several, when REQ-BRN-070's setting handed over every root; otherwise as `target`. */
  private async targets(repository?: Repository | readonly Repository[]): Promise<readonly Repository[]> {
    if (Array.isArray(repository)) return repository;
    const one = await this.target(repository as Repository | undefined);
    return one ? [one] : [];
  }

  private async head(root: string): Promise<string> {
    return (await this.repositories.git.text(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: root })).trim();
  }

  /**
   * REQ-BRN-070: one operation across several repositories stops at the first that stops, and
   * says which were not started — a subset acted on silently is what the requirement forbids.
   */
  private notStarted(stopped: Repository, rest: readonly Repository[]): void {
    if (rest.length === 0) return;
    void safeWindow.showInformationMessage(vscode.l10n.t('{0} stopped, so these were not started: {1}.',
      stopped.identity.label, rest.map((each) => each.identity.label).join(', ')));
  }

  /**
   * Run one mutating git command under cancellable progress.
   *
   * `steps`, for a multi-commit cherry-pick: git prints `[<branch> <hash>] <subject>` on stdout
   * as each commit lands (measured, git 2.55), and each one moves the bar by its share
   * (REQ-NTF-011). A failure names the operation, the repository and git's own words, with
   * the way to the console (REQ-NTF-002); a cancel is the caller's to report, because only
   * the caller knows what a step is (REQ-NTF-012).
   */
  private async run(
    repository: Repository, args: string[], what: string, failed: string, steps?: number, env?: Record<string, string>,
    /** Review mode: the ticket of the plan the rebase editor's caller had reviewed. */
    review?: ReviewOption,
    /** REQ-SYN-043: marked files in the way are set aside, without a question, and take the incoming version. */
    taking = false,
    /** What the command checks in its own job, and the signal that then stops it. */
    check?: ReturnType<typeof guard>,
  ): Promise<'done' | 'stopped' | 'cancelled'> {
    const locksBefore = await lockFiles(repository.gitDir);
    const start = () => gitProgress(
      { title: what, cancellable: true },
      async (progress, token) => {
        let landed = 0;
        let pending = '';
        return this.repositories.git.run(args, {
          cwd: repository.root,
          intent: 'mutate',
          ...check,
          signal: check ? AbortSignal.any([abortOn(token), check.signal]) : abortOn(token),
          onStderr: progressLines((line) => progress.report({ message: line })),
          ...(env ? { env } : {}),
          ...(review ? { review } : {}),
          ...(steps !== undefined ? {
            onStdout: (chunk: string) => {
              const lines = (pending + chunk).split('\n');
              pending = lines.pop() ?? '';
              for (const line of lines) {
                const subject = /^\[[^\]]* [0-9a-f]{7,}\] (.*)$/.exec(line)?.[1];
                if (subject === undefined) continue;
                landed += 1;
                progress.report({
                  message: localise(cherryPickProgress(subject, landed, steps)),
                  increment: percentComplete(landed, steps) - percentComplete(landed - 1, steps),
                });
              }
            },
          } : {}),
        });
      },
    );
    const result = taking ? await runTaking(this.repositories, repository, failed, start) : await start();
    await this.repositories.rescan();
    if (result.exitCode === 0) return 'done';
    if (result.cancelled) {
      // A git that did not start left no lock: one that is there now is another program's.
      if (!result.notStarted) void offerToRemoveLeftLocks(repository.gitDir, locksBefore);
      return 'cancelled';
    }

    // A conflict is not a failure to report and forget: the in-progress indicator now
    // shows the state and offers exactly the actions git will accept (REQ-GIT-013).
    const notification = failureNotification({
      operation: failed, repository: repository.identity.label, stderr: result.stderr, exitCode: result.exitCode,
    });
    const entryId = this.console.lastEntryId;
    if (entryId !== undefined) notification.consoleEntryId = entryId;
    void present(notification, this.console);
    return 'stopped';
  }

  /** Pick options from a table, each labelled with its effect (REQ-APL-001, REQ-APL-010). */
  /**
   * The options dialog. One this git cannot run stays in the list with its reason underneath,
   * and is left out with that reason said if it is picked anyway: a quick pick has no
   * disabled rows.
   */
  private async pickOptions<T extends { id: string; flag: string; description: string }>(
    options: readonly T[],
    title: string,
    unavailable: (option: T) => string | null = () => null,
    placeHolder = vscode.l10n.t('Select none for the ordinary behaviour'),
  ): Promise<string[] | undefined> {
    // REQ-APL-041: each row's git option is its grey description.
    const picked = await vscode.window.showQuickPick(
      options.map((option) => optionRow(option, unavailable(option))),
      { title, canPickMany: true, placeHolder },
    );
    if (!picked) return undefined;
    for (const item of picked.filter((each) => each.reason)) {
      void safeWindow.showInformationMessage(vscode.l10n.t('{0} was left out. {1}', item.label, item.reason as string));
    }
    return picked.filter((item) => !item.reason).map((item) => item.id);
  }

  // --- Merge (REQ-APL-001…003) ---------------------------------------------------------

  async merge(branch?: string, repository?: Repository | readonly Repository[]): Promise<void> {
    const targets = await this.targets(repository);
    if (targets.length === 0) return;
    const several = targets.length > 1;

    const name = branch ?? (await safeWindow.showInputBox({
      title: vscode.l10n.t('Merge'),
      prompt: vscode.l10n.t('Branch to merge into the current one'),
    }))?.trim();
    if (!name) return;

    // REQ-APL-002: say it rather than making an empty merge to find out — per repository.
    const pending: Repository[] = [];
    for (const target of targets) {
      const merged = await this.repositories.git.run(alreadyMergedProbeArgs(name), { cwd: target.root });
      if (merged.exitCode !== 0) {
        pending.push(target);
        continue;
      }
      const said = localise(alreadyMergedMessage(name));
      void safeWindow.showInformationMessage(several ? `${target.identity.label}: ${said}` : said);
    }
    if (pending.length === 0) return;

    const options = await this.pickOptions(MERGE_OPTIONS, `Add Merge Options — ${name}`);
    if (options === undefined) return;

    const clashes = conflictingMergeOptions(options);
    if (clashes.length > 0) {
      const named = clashes.map(([a, b]) => `${describe(MERGE_OPTIONS, a)} and ${describe(MERGE_OPTIONS, b)}`);
      void safeWindow.showErrorMessage(vscode.l10n.t('Those options contradict each other: {0}.', named.join('; ')));
      return;
    }

    let message: string | undefined;
    if (options.includes('message')) {
      message = await safeWindow.showInputBox({ title: vscode.l10n.t('Merge {0}', name), prompt: vscode.l10n.t('Merge commit message') });
      if (message === undefined) return;
    }

    const args = mergeArgs({ branch: name, options, ...(message !== undefined ? { message } : {}) });
    for (const [index, target] of pending.entries()) {
      if (await this.run(target, args, several ? `Merging ${name} in ${target.identity.label}` : `Merging ${name}`, vscode.l10n.t('merge {0}', name), undefined, undefined, undefined, true) === 'done') continue;
      this.notStarted(target, pending.slice(index + 1));
      return;
    }
  }

  // --- Rebase (REQ-APL-010…013) --------------------------------------------------------

  /** REQ-APL-040: `origin/HEAD`'s target, or null when git has none (no origin, or never set). */
  private async remoteHead(root: string): Promise<string | null> {
    let out = '';
    const result = await this.repositories.git.run(remoteHeadArgs(), { cwd: root, onStdout: (chunk) => (out += chunk) });
    return result.exitCode === 0 ? out : null;
  }

  /**
   * True, and said, while an operation is open: the changes can be its resolution, and the stash would take them out of
   * it. Asked again before the stash, as the dialogs can stay open for long. A bisect has no resolution.
   */
  private async rebaseRefused(target: Repository): Promise<boolean> {
    const open = await openOperation(this.repositories, target.root);
    if (open === null || open === 'bisect') return false;
    void safeWindow.showWarningMessage(localise(cannotDuring('Rebase', open)));
    return true;
  }

  async rebase(upstream?: string, repository?: Repository | readonly Repository[], page?: Asking): Promise<void> {
    const targets = await this.targets(repository);
    const first = targets[0];
    if (!first) return;
    // Each repository before the questions, to compare in the job of its first command.
    const git = this.repositories.git;
    const before = new Map<string, Now | undefined>();
    for (const target of targets) before.set(target.root, await branchNow(git, target.root));
    let asked = false;
    for (const target of targets) if (await this.rebaseRefused(target)) return;
    const several = targets.length > 1;
    // Asked once for all of them, so one that is read-only refuses the question.
    const acted = { git, root: (targets.find((target) => !git.trusts(target.root)) ?? first).root };

    const onto = upstream ?? (await safeWindow.showInputBox({
      title: vscode.l10n.t('Rebase'),
      prompt: vscode.l10n.t('new base (branch or hash)'),
      // REQ-APL-040: origin's default branch first (`origin/main`), then the upstream.
      value: rebaseDefault(await this.remoteHead(first.root), first.state.upstream),
    }))?.trim();
    if (!onto) return;

    // REQ-APL-013: rebasing what has already been pushed to a protected branch duplicates
    // commits, and the reasoning is worth more than the refusal. Asked once, if any root is.
    const published = await Promise.all(targets.map((target) => publishedCheck(this.repositories.git, target)));
    if (published.some((each) => each.pushed && each.protectedBranch)) {
      const title = 'Rebasing Published Commit';
      const question = { message: PUBLISHED_REBASE_WARNING, detail: title, page: { title, text: PUBLISHED_REBASE_WARNING }, buttons: [PUBLISHED_REBASE_CHOICES.proceed], repository: acted };
      const roots = targets.filter((_, at) => published[at]!.pushed && published[at]!.protectedBranch).map((target) => target.root);
      const picked = await askEither(page, askedIn(this.repositories.all, roots, question));
      if (picked !== PUBLISHED_REBASE_CHOICES.proceed) return;
      asked = true;
    }

    const version = parseVersion(await this.repositories.git.text(['--version'], { cwd: first.root }));
    // REQ-APL-041: the hint names the `--no-autostash` every rebase from here passes.
    const hint = localise(REBASE_PLACEHOLDER);
    const options = await this.pickOptions(REBASE_OPTIONS, `Add Rebase Options — ${onto}`, (option) => {
      const reason = unavailableReason(option, version);
      return reason ? localise(reason) : null;
    }, hint);
    if (options === undefined) return;

    if (editorCannotShowMerges(options)) {
      void safeWindow.showErrorMessage(localise(EDITOR_CANNOT_SHOW_MERGES));
      return;
    }
    // The two options that take a value ask for it; Esc on either rebases nothing (they did nothing at all before).
    let newBase: string | undefined;
    if (options.includes('onto')) {
      newBase = (await safeWindow.showInputBox({
        title: vscode.l10n.t('Rebase: New Base (--onto)'),
        prompt: vscode.l10n.t('The commits after {0} go onto this branch or hash', onto),
        value: rebaseDefault(await this.remoteHead(first.root), first.state.upstream),
      }))?.trim();
      if (!newBase) return;
    }
    let branch: string | undefined;
    if (options.includes('switchBranch')) {
      const names = (await this.repositories.git.text(['for-each-ref', '--format=%(refname:short)', 'refs/heads'], { cwd: first.root }))
        .split('\n').map((line) => line.trim()).filter(Boolean);
      branch = (await vscode.window.showQuickPick(names.map((name) => ({ label: name })), {
        title: vscode.l10n.t('Rebase: Branch to Rebase'),
        placeHolder: vscode.l10n.t('Select the branch to check out and rebase onto {0}', onto),
      }))?.label;
      if (!branch) return;
      for (const target of targets) {
        const [is, there] = [before.get(target.root), await refsNow(git, target.root, [`refs/heads/${branch}`])];
        before.set(target.root, is && there && { ...is, ...there });
      }
    }
    // The rebase runs `--no-autostash`, so uncommitted changes are offered Stash and Continue, its
    // entry popped with `--index` once that repository's rebase is over (`putBackAside`): what was staged stays staged.
    const dirty = new Set<string>();
    for (const target of targets) {
      // git's rebase leaves submodules out of its clean-tree check, so this does too, but for a staged pointer or a
      // typechange, refused here before any repository starts (`rebaseDirt`).
      const dirt = await readRebaseDirt(this.repositories.git, target.root);
      if (dirt.pointers.length > 0) {
        void safeWindow.showWarningMessage(localise(submodulePointerStaged('Rebase', dirt.pointers)));
        return;
      }
      if (dirt.dirty) dirty.add(target.root);
    }
    const stashAndContinue = vscode.l10n.t('Stash and Continue');
    // REQ-SYN-043: where every change is to a marked file, there is nothing to ask.
    const asks: string[] = [];
    for (const target of targets) if (dirty.has(target.root) && !(await everyChangeMarked(git, target))) asks.push(target.root);
    if (asks.length > 0) {
      const question = { message: localise(treeIsDirty('Rebase')), buttons: [stashAndContinue], repository: acted };
      if ((await askEither(page, askedIn(this.repositories.all, asks, question))) !== stashAndContinue) return;
      asked = true;
    }
    const interactive = options.includes('interactive') && this.planRebase !== undefined;

    const args = rebaseArgs({
      upstream: onto, ...(newBase ? { onto: newBase } : {}), ...(branch ? { branch } : {}),
      options: interactive ? options : options.filter((id) => id !== 'interactive'),
    });
    // The editor holds one plan: to find that out after the stash would set the files aside for nothing.
    if (interactive && this.editorOpen()) return;
    for (const target of targets) this.rebased.delete(target.root);
    const succeeded: Rebased[] = [];
    for (const [index, target] of targets.entries()) {
      let aside: SetAside | undefined;
      let planned = async () => true;
      // A plan and a roll back use the commits from before the review page, so no change that it shows can go on with them.
      const same = async (seen?: Seen) => {
        const [now, there] = [await branchNow(git, target.root), branch ? await refsNow(git, target.root, [`refs/heads/${branch}`]) : {}];
        const was = before.get(target.root);
        const named = interactive || several ? undefined : seen;
        // A commit that the page named also changes how many commits the upstream does not have, which the page does not count.
        const count = named?.has('head') ? { missing: '' } : {};
        return unchanged(was && { ...was, ...count }, now && there && { ...now, ...there, ...count }, named) && planned();
      };
      // The rebase editor stays open for as long as the user wants, so it counts as a question.
      const check = asked || interactive ? guard(same) : undefined;
      const stopped = () => changedMeanwhile('Rebase', several ? { repository: target.identity.label, done: succeeded.map((each) => each.label) } : undefined);
      try {
        if (dirty.has(target.root)) {
          if (await this.rebaseRefused(target)) {
            this.notStarted(target, targets.slice(index + 1));
            return;
          }
          const { pushed, ref } = await stashAll(git, target, 'GongJuBao: set aside before Rebase', undefined, undefined, check);
          if (check?.signal.aborted) {
            stopped();
            return;
          }
          if (ref) aside = { root: target.root, sha: ref, operation: 'Rebase', incoming: true };
          if (pushed.exitCode !== 0 || !ref) {
            // As Stash and Continue says it for a rewrite: no entry, a still dirty tree.
            if (pushed.exitCode === 0) void safeWindow.showWarningMessage(vscode.l10n.t('Stash and Continue set nothing aside: git made no stash entry, as for changes inside a submodule. {0} was not started.', 'Rebase'));
            else if (!pushed.cancelled) void safeWindow.showWarningMessage(vscode.l10n.t('{0} stopped: {1}.', 'Stashing', gitReason(pushed)));
            this.notStarted(target, targets.slice(index + 1));
            return;
          }
          // Asked again on what the entry left, as a rewrite asks; a submodule's own
          // change with `submodule.recurse` on stays dirty, and on git 2.25-2.29 the rebase could delete it.
          if ((await readRebaseDirt(this.repositories.git, target.root)).dirty) {
            void safeWindow.showWarningMessage(localise(treeIsDirty('Rebase')));
            this.notStarted(target, targets.slice(index + 1));
            return;
          }
        }
        const before = await this.head(target.root);
        // One editor per repository, before its rebase starts. Closing it stops here like a
        // conflict would, so the repositories after it are named as not started.
        const plan = interactive ? await this.planRebase?.(target, args, newBase ?? onto, page) : undefined;
        if (interactive && !plan) {
          this.notStarted(target, targets.slice(index + 1));
          return;
        }
        if (plan) planned = plan.same;
        let outcome: 'done' | 'stopped' | 'cancelled';
        try {
          outcome = await this.run(target, args, several ? `Rebasing ${target.identity.label} onto ${newBase ?? onto}` : `Rebasing onto ${newBase ?? onto}`, vscode.l10n.t('rebase onto {0}', newBase ?? onto), undefined, plan?.env, plan?.review, false, check);
        } finally {
          plan?.dispose();
        }
        if (check?.signal.aborted) {
          stopped();
          return;
        }
        if (outcome === 'done') {
          succeeded.push({ root: target.root, label: target.identity.label, before, after: await this.head(target.root) });
          continue;
        }
        // REQ-APL-012: aborting this one will offer to move the others back.
        if (succeeded.length > 0) this.rebased.set(target.root, { before, succeeded });
        this.notStarted(target, targets.slice(index + 1));
        return;
      } finally {
        if (aside) await putBackAside(this.repositories, aside);
      }
    }
  }

  /**
   * REQ-APL-012: abort a rebase that stopped part-way through a multi-repository rebase, and
   * offer to roll back the repositories it had already rebased, naming them.
   *
   * Returns false when there is nothing to offer — no other repository was rebased, or the
   * rebase in progress is not the one that stopped (its ORIG_HEAD, which git sets when a
   * rebase starts, is not the HEAD recorded then) — and the caller aborts as usual. A
   * repository whose branch has moved since is left alone and named: rolling it back would
   * throw away what moved it. `same`: whether what the caller asked about the abort is still so.
   */
  async abortRebase(repository: Repository, page: Asking | undefined, same: () => Promise<boolean> | false): Promise<boolean> {
    const record = this.rebased.get(repository.root);
    if (!record) return false;
    const orig = (await this.repositories.git.text(['rev-parse', '--verify', '--quiet', 'ORIG_HEAD'], { cwd: repository.root })).trim();
    if (orig !== record.before) {
      this.rebased.delete(repository.root);
      return false;
    }

    const only = vscode.l10n.t(ABORT_ROLLBACK_CHOICES.only);
    const rollback = vscode.l10n.t(ABORT_ROLLBACK_CHOICES.rollback);
    const says = localise(abortRollbackQuestion(onOneLine(repository.identity.label), record.succeeded.map((each) => onOneLine(each.label))));
    const picked = await askEither(page, { ...titled(vscode.l10n.t('Abort Rebase?'), says), message: says, buttons: [only, rollback], repository: { git: this.repositories.git, root: repository.root } });
    if (picked !== only && picked !== rollback) return true;

    const aborted = await runUnchanged(this.repositories.git, ['rebase', '--abort'], { cwd: repository.root }, async () => same());
    if (aborted === null) {
      changedMeanwhile('Abort Rebase');
      return true;
    }
    this.rebased.delete(repository.root);
    if (aborted.exitCode !== 0) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not abort the rebase in {0}: {1}.', repository.identity.label, gitReason(aborted)));
      await this.repositories.rescan();
      return true;
    }
    if (picked === rollback) {
      const problems: string[] = [];
      for (const [index, each] of record.succeeded.entries()) {
        if (await this.head(each.root) !== each.after) {
          problems.push(vscode.l10n.t('{0} has moved since the rebase, so it was left as it is.', each.label));
          continue;
        }
        const reset = await this.repositories.git.run(rebaseRollbackArgs(each.before), { cwd: each.root, intent: 'mutate' });
        if (reset.cancelled) {
          // Cancel on a review page stops the rest; those before it are rolled back. Said even for
          // the first: the rebase was aborted, so leaving the others is not nothing.
          void safeWindow.showInformationMessage(vscode.l10n.t('Rollback was cancelled; not rolled back: {0}.',
            record.succeeded.slice(index).map((rest) => rest.label).join(', ')));
          break;
        }
        if (reset.exitCode !== 0) problems.push(`${each.label}: ${lastLine(reset.stderr)}`);
      }
      if (problems.length > 0) void safeWindow.showWarningMessage(problems.join('\n'));
    }
    await this.repositories.rescan();
    return true;
  }

  // --- Cherry-pick (REQ-APL-020…023) ---------------------------------------------------

  /**
   * REQ-APL-020: a multi-commit selection, applied oldest-first, stopping at the first
   * conflict — which is git's own behaviour for one invocation, so one is what it gets.
   */
  async cherryPick(commits: readonly string[], repository?: Repository): Promise<void> {
    const target = await this.target(repository);
    if (!target || commits.length === 0) return;

    const lines = (out: string): string[] => out.split('\n').map((line) => line.trim()).filter(Boolean);
    let inOrder = lines(await this.repositories.git.text(orderCommitsArgs(commits), { cwd: target.root }));
    if (inOrder.length === 0) return;
    if (inOrder.length > 1) {
      const base = (await this.repositories.git.text(['merge-base', '--octopus', ...inOrder], { cwd: target.root })).trim();
      if (base !== '') {
        const wanted = new Set(inOrder);
        const walked = lines(await this.repositories.git.text(ancestryOrderArgs(inOrder, base), { cwd: target.root }))
          .filter((hash) => wanted.has(hash));
        if (walked.length === inOrder.length) inOrder = walked;
      }
    }

    // REQ-APL-021: the setting decides, and its default is conditional the way the
    // specification's is — on for commits already pushed to a protected branch, where the
    // original stays and the duplicate needs to say where it came from.
    const patterns = protectedBranchPatterns(folderScope(target));
    const remoteBranches = (await this.repositories.git.text(remoteBranchesContainingArgs(inOrder), { cwd: target.root }))
      .split('\n').map((line) => line.trim()).filter(Boolean);
    const reference = referenceByDefault(
      pushedToProtected(remoteBranches, (branch) => isProtected(branch, patterns)),
      read<unknown>('cherryPick.addSuffix', folderScope(target)),
    );
    const before = await this.head(target.root);
    const outcome = await this.run(
      target,
      cherryPickArgs({ commits: inOrder, reference, version: parseVersion(await this.repositories.git.text(['--version'], { cwd: target.root })) }),
      inOrder.length === 1 ? 'Cherry-picking' : `Cherry-picking ${inOrder.length} commits`,
      inOrder.length === 1 ? vscode.l10n.t('cherry-pick {0}', inOrder[0]!.slice(0, 8)) : vscode.l10n.t('cherry-pick {0} commits', inOrder.length),
      inOrder.length,
    );
    if (outcome !== 'cancelled') return;
    // REQ-NTF-012: what the cancel left behind, counted from history rather than from the
    // lines git managed to print before it was stopped.
    const applied = Number((await this.repositories.git.text(
      ['rev-list', '--count', `${before}..HEAD`], { cwd: target.root })).trim()) || 0;
    void safeWindow.showWarningMessage(localise(cancellationReport({
      operation: message('Cherry-pick'), repository: target.identity.label, applied, total: inOrder.length,
    })));
  }

  // --- Revert (REQ-APL-030…033) --------------------------------------------------------

  /**
   * REQ-APL-030: an inverse commit, available on pushed commits and protected branches.
   *
   * Nothing here consults `protectedBranches`, deliberately — revert leaves the original
   * in history, so the reasons force push and rebase are gated do not apply.
   */
  async revert(commits: readonly string[], repository?: Repository): Promise<void> {
    const target = await this.target(repository);
    if (!target || commits.length === 0) return;

    let mainline: number | undefined;
    if (commits.length === 1) {
      const commit = commits[0] as string;
      const parents = parseParents(await this.repositories.git.text(parentsArgs(commit), { cwd: target.root }));

      if (isMergeCommit(parents)) {
        // REQ-APL-031: git refuses without `-m <n>`, and `<n>` is an index nobody can
        // guess from the error. Both parents are named and described.
        const subjects = await Promise.all(parents.map((parent) => this.subjectOf(target, parent)));
        const picked = await vscode.window.showQuickPick(
          mainlineChoices(parents, subjects).map((choice) => ({
            label: choice.label,
            description: choice.description,
            mainline: choice.mainline,
          })),
          {
            title: vscode.l10n.t('Which side of the merge should be kept?'),
            placeHolder: vscode.l10n.t('Select the mainline parent'),
          },
        );
        if (!picked) return;
        mainline = picked.mainline;
      }
    }

    await this.run(
      target,
      revertArgs({ commits, ...(mainline !== undefined ? { mainline } : {}) }),
      commits.length === 1 ? 'Reverting' : `Reverting ${commits.length} commits`,
      commits.length === 1 ? vscode.l10n.t('revert {0}', commits[0]!.slice(0, 8)) : vscode.l10n.t('revert {0} commits', commits.length),
    );
  }

  private async subjectOf(repository: Repository, commit: string): Promise<string> {
    const out = await this.repositories.git.text(
      ['log', '-1', '--format=%s', '--end-of-options', commit],
      { cwd: repository.root },
    );
    return out.trim();
  }
}

function describe(options: readonly { id: string; description: string }[], id: string): string {
  return options.find((option) => option.id === id)?.description ?? id;
}
