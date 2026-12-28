import * as vscode from 'vscode';
import {
  PULL_OPTIONS, pullArgs, conflictingOptions, defaultPullOptions,
  PULL_DEFAULTS, localChangePrompt, overwrittenPaths,
  type PullDefault,
} from '../core/sync/pull';
import { lastLine, progressLines, gitReason } from '../core/git/delimited';
import { remoteBranchOf } from '../core/branches/manage';
import { localise } from '../l10n';
import { optionLikeOperand, optionLikeRefusal } from '../core/sync/operands';
import { message } from '../core/l10n/message';
import { askLocalChanges } from '../git/local-changes';
import { abortOn, stashAll, stashAllArgs, popStash, keptWhileStopped, openOperation, offerKeptStash, resolveRepository, restoreAsideCommand, noteConflictSource, stashPushFailed, stashesBefore, takeStranded } from '../git/operations';
import { incomingMarksOf, markedInTheWay, sayTaken } from '../git/incoming';
import { stashMessage } from '../core/sync/update';
import { describePull } from '../core/review/describe';
import { touchesOf, putBackStep, type Plan, type PlanStep, type Ticket } from '../core/review/plan';
import { createNonce } from '../core/log/csp';
import { planHooks, remoteUrl } from '../review/hooks';
import { sourceFraming } from '../core/conflicts/framing';
import { read, folderScope } from '../settings';
import type { Repository, RepositoryManager } from '../repository/manager';
import { gitProgress, safeWindow } from '../notify/messages';
import { askEither, askedIn, changedMeanwhile, titled } from '../notify/question';
import type { Asking } from '../core/question';
import { diskNow, guard, repositoryNow, unchanged } from '../commit/files-now';

type PullRequestShape = { remote: string; branch: string; options: readonly string[] };

/**
 * Pull, its options, and the dirty working tree (REQ-SYN-010, REQ-SYN-011).
 *
 * The options are offered as described choices rather than flags — REQ-SYN-010 is explicit
 * that a bare flag name is not an option description — and the flags they become are in
 * the Git console, which is where the requirement's acceptance is read.
 */
export class Puller {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly output: vscode.LogOutputChannel,
  ) {}

  /** REQ-SYN-010: remote and branch, defaulting to the tracked upstream. */
  private async askWhere(repository: Repository): Promise<{ remote: string; branch: string } | undefined> {
    const remotes = await this.repositories.git.remoteNames(repository.root);
    // By the known remote names, not the first slash.
    const tracked = repository.state.upstream ? remoteBranchOf(repository.state.upstream, remotes) ?? undefined : undefined;
    if (remotes.length === 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} has no remote to pull from.', repository.identity.label));
      return undefined;
    }

    const remote = remotes.length === 1
      ? remotes[0] as string
      : await vscode.window.showQuickPick(remotes, {
        title: vscode.l10n.t('Pull — {0}', repository.identity.label),
        placeHolder: tracked
          ? vscode.l10n.t('Remote (tracking {0})', tracked.remote)
          : vscode.l10n.t('Remote'),
      });
    if (!remote) return undefined;

    const branch = await safeWindow.showInputBox({
      title: vscode.l10n.t('Pull from {0}', remote),
      prompt: vscode.l10n.t('Branch to pull'),
      value: tracked?.branch ?? repository.state.branch ?? '',
      validateInput: (value) => (value.trim() === '' ? 'A branch is required' : undefined),
    });
    return branch ? { remote, branch: branch.trim() } : undefined;
  }

  /** REQ-SYN-042: what is ticked before the user touches the dialog. */
  private preference(repository: Repository): PullDefault {
    const configured = read<string>('pullDefault', folderScope(repository));
    return (PULL_DEFAULTS as readonly string[]).includes(configured)
      ? (configured as PullDefault)
      : 'rebaseAutostash';
  }

  /** REQ-SYN-010: the options, each described rather than named by its flag. */
  private async askOptions(repository: Repository): Promise<string[] | undefined> {
    // REQ-SYN-042's default arrives as a tick rather than as an argument appended later, so
    // what the console shows is what the dialog showed. `branchDefault` ticks nothing and
    // the pull then carries no flags at all, which is what defers to the user's own
    // `pull.rebase` and `rebase.autoStash`.
    const ticked = new Set(defaultPullOptions(this.preference(repository)));
    const picked = await vscode.window.showQuickPick(
      PULL_OPTIONS.map((option) => ({
        label: option.title,
        detail: option.description,
        id: option.id,
        picked: ticked.has(option.id),
      })),
      {
        title: vscode.l10n.t('Pull options'),
        placeHolder: vscode.l10n.t('Select none for an ordinary pull'),
        canPickMany: true,
      },
    );
    if (!picked) return undefined;

    const chosen = picked.map((item) => item.id);
    const clashes = conflictingOptions(chosen);
    if (clashes.length > 0) {
      const named = clashes
        .map(([a, b]) => `${titleOf(a)} and ${titleOf(b)}`)
        .join('; ');
      void safeWindow.showErrorMessage(vscode.l10n.t('Those options contradict each other: {0}.', named));
      return undefined;
    }
    return chosen;
  }

  async pull(repository?: Repository, page?: Asking): Promise<void> {
    const target = repository ?? await this.pickRepositoryOrAll();
    if (target === 'all') {
      await vscode.commands.executeCommand('gongjubao.pullAll');
      return;
    }
    if (!target) return;

    const where = await this.askWhere(target);
    if (!where) return;
    const options = await this.askOptions(target);
    if (options === undefined) return;

    const result = await this.run(target, { ...where, options });
    // The refusal that was already read, handed on. Running the pull again to collect it
    // would be a second mutating command against the same repository for a message we
    // already have — and one that could behave differently the second time.
    if (result.outcome === 'blocked') {
      await this.resolveLocalChanges(target, { ...where, options }, result.stderr, page);
    }
  }

  /**
   * REQ-SYN-012: with several repositories, the picker Pull opens leads with All Repositories
   * (Pull All Repositories); with one, that one, as `resolveRepository` does.
   */
  private async pickRepositoryOrAll(): Promise<Repository | 'all' | undefined> {
    const all = this.repositories.all;
    if (all.length <= 1) return resolveRepository(this.repositories);
    const picked = await vscode.window.showQuickPick(
      [
        {
          label: vscode.l10n.t('All Repositories'),
          description: vscode.l10n.t('each from its upstream, with the default options'),
          candidate: 'all' as const,
        },
        ...all.map((candidate) => ({ label: candidate.identity.label, description: candidate.root, candidate })),
      ],
      { title: vscode.l10n.t('Pull'), placeHolder: vscode.l10n.t('Select a repository, or all of them') },
    );
    return picked?.candidate;
  }

  /** One `git pull`, with progress and cancellation. */
  private async run(
    repository: Repository,
    request: PullRequestShape,
    /**
     * The approved plan's ticket and this pull's step in it; without one, the pull is its own plan. `quiet`: the caller
     * says a failure, with `reason`.
     */
    approved?: { ticket: Ticket; step: number; quiet?: true },
  ): Promise<{ outcome: 'ok' | 'failed' | 'blocked' | 'cancelled'; stderr: string; reason?: string }> {
    const args = pullArgs(request);
    // A remote or branch git's internal fetch would read as an option is refused here.
    if (args === null) {
      const named = optionLikeOperand(request.remote) ?? request.remote;
      void safeWindow.showErrorMessage(localise(optionLikeRefusal(named)));
      return { outcome: 'failed', stderr: '' };
    }
    // Review mode: reviewed before the progress, as one plan with its own words.
    const review = approved ?? await this.approve(repository, request, [this.pullStep(repository, request, args, false)]);
    if (review === 'cancel') return { outcome: 'cancelled', stderr: '' };
    return gitProgress(
      { title: vscode.l10n.t('Pulling {0} from {1}', request.branch, request.remote), cancellable: true },
      async (progress, token) => {
        const before = await stashesBefore(this.repositories.git, repository);
        const result = await this.repositories.git.run(args, {
          cwd: repository.root,
          intent: 'mutate',
          review,
          signal: abortOn(token),
          onStderr: progressLines((line) => progress.report({ message: line })),
        });
        await takeStranded(this.repositories.git, repository, before);
        await this.repositories.rescan();

        if (result.cancelled) return { outcome: 'cancelled', stderr: result.stderr };
        if (result.exitCode === 0) return { outcome: 'ok', stderr: result.stderr };

        // REQ-SYN-011: git's refusal over local changes is not an error to report, it is a
        // question to ask.
        if (overwrittenPaths(result.stderr).length > 0 || await markedInTheWay(this.repositories.git, repository, result.stderr)) return { outcome: 'blocked', stderr: result.stderr };

        const reason = gitReason(result);
        if (!approved?.quiet) void safeWindow.showErrorMessage(vscode.l10n.t('Could not pull: {0}.', reason));
        return { outcome: 'failed', stderr: result.stderr, reason };
      },
    );
  }

  /** The pull as a plan step: what a reviewer sees, and what the ticket holds it to. */
  private pullStep(repository: Repository, request: PullRequestShape, args: readonly string[], setAside: boolean): PlanStep {
    return {
      title: message('Pull {0}/{1}', request.remote, request.branch),
      executable: 'git',
      argv: [...args],
      cwd: repository.root,
      network: true,
      mayBeFollowedBy: [
        ...(setAside ? [] : [{ when: message('git refuses because local changes would be overwritten'), then: 'asks' as const }]),
        { when: message('the fetched commits conflict with yours'), then: 'stops' as const },
      ],
    };
  }

  /**
   * One review page for the pull and what is set aside around it, and its ticket; `'cancel'`
   * when declined. At review level none the ticket is issued without a page.
   */
  private async approve(repository: Repository, request: PullRequestShape, steps: PlanStep[], setAside?: 'smart' | 'force', files: readonly string[] = []): Promise<{ ticket: Ticket; step: number } | 'cancel'> {
    const git = this.repositories.git;
    const [url, hooks] = await Promise.all([remoteUrl(git, repository.root, request.remote), planHooks(git, repository.root, steps)]);
    const into = repository.state.branch ?? null;
    const plan: Plan = {
      id: createNonce(),
      operation: 'pull',
      repository: { root: repository.root, label: repository.identity.label },
      steps,
      description: describePull({ remote: request.remote, branch: request.branch, into, options: request.options, ...(setAside ? { setAside } : {}) }),
      // The files set aside, where any are; what the fetch brings is not known before it runs.
      touches: touchesOf(files, {
        refs: [...(into ? [`refs/heads/${into}`] : ['HEAD']), `refs/remotes/${request.remote}/${request.branch}`, ...(setAside ? ['refs/stash'] : [])],
        remote: { name: request.remote, url },
        hooks,
      }),
    };
    const ticket = await git.review(plan);
    return ticket === 'cancel' ? 'cancel' : { ticket, step: 0 };
  }

  /**
   * True, and said, while an operation is open: the changes in the pull's way can be its resolution, so neither Smart
   * nor Force may set them aside. Asked again after the dialogs, which can stay open for long.
   */
  private async refusedWhileOpen(repository: Repository): Promise<boolean> {
    const open = await openOperation(this.repositories, repository.root);
    if (open) void safeWindow.showErrorMessage(vscode.l10n.t('Could not pull: a {0} is in progress, and local changes are in the way. Finish or abort it first. Nothing was set aside.', open));
    return open !== null;
  }

  /**
   * REQ-SYN-011: the same three choices Smart Checkout offers.
   *
   * Not git's raw message, which names the files and then tells the user to commit or
   * stash them — advice the extension is in a position to act on.
   */
  private async resolveLocalChanges(
    repository: Repository,
    request: { remote: string; branch: string; options: readonly string[] },
    stderr: string,
    page: Asking | undefined,
  ): Promise<void> {
    const files = overwrittenPaths(stderr);
    const now = async () => {
      const disk = diskNow(repository.root, files);
      const rest = await repositoryNow(this.repositories.git, repository.root);
      return rest === undefined ? undefined : { ...rest, disk };
    };
    const asked = await now();
    const check = guard(async (seen) => unchanged(asked, await now(), seen));
    if (await this.refusedWhileOpen(repository)) return;
    const prompt = localChangePrompt('Pull', files);

    // REQ-SYN-043: only marked files in the way are no question.
    const choice = await markedInTheWay(this.repositories.git, repository, stderr) ? 'smart'
      : await askLocalChanges('Pull', prompt, files, this.repositories.git, repository.root, `${request.remote}/${request.branch}`, undefined, page,
        (question) => askedIn(this.repositories.all, repository.root, question));
    if (choice === 'cancel') return;

    if (choice === 'force') {
      // REQ-BRN-021: force requires a second confirmation that names the loss.
      const { message: says, page: over } = titled(
        localise(message('Discard your local changes to {0} {0,choice,1#file|2#files} and pull?', files.length)),
        vscode.l10n.t('They are put in a stash, staged and unstaged alike, so `git stash pop` can bring them back.'));
      const confirmed = await askEither(page, askedIn(this.repositories.all, repository.root,
        { message: says, page: { ...over!, list: files }, buttons: ['Discard and Pull'], repository: { git: this.repositories.git, root: repository.root } }));
      if (confirmed !== 'Discard and Pull') return;

      // `checkout -- <files>` restored from the index,
      // so unstaged work on a staged file was lost and the staged half still blocked the pull.
      // The named files go to a stash instead, both halves, and come back with `git stash pop`.
      // `stash push` runs with pathspec magic on (`pathspecEnvFor`), so each path is marked
      // `:(literal)`: a file named `a[1].txt` swept `a1.txt` into the stash too.
      const args = pullArgs(request);
      if (args === null) return;
      const setAside = ['stash', 'push', '--include-untracked', '-m', `gongjubao: force pull ${request.remote}/${request.branch}`, '--',
        ...files.map((file) => `:(literal)${file}`)];
      // Review mode: both steps on one page, the existing confirmation first.
      const approved = await this.approve(repository, request, [
        { title: message('Set the files in the way aside'), executable: 'git', argv: setAside, cwd: repository.root, network: false },
        this.pullStep(repository, request, args, true),
      ], 'force', files);
      if (approved === 'cancel' || await this.refusedWhileOpen(repository)) return;
      const stashOf = async () => (await this.repositories.git.text(['rev-parse', '--verify', '--quiet', 'refs/stash'], { cwd: repository.root })).trim();
      const before = await stashOf();
      const staged = async () => ((await this.repositories.git.textOrNull(['diff', '--cached', '--name-only', '--no-renames', '-z'], { cwd: repository.root })) ?? '').split('\0').filter(Boolean);
      const set = await this.repositories.git.run(setAside, { cwd: repository.root, intent: 'mutate', review: approved, ...check });
      if (check.signal.aborted) {
        changedMeanwhile(vscode.l10n.t('Pull'));
        return;
      }
      // Named by its commit, not by `stash@{0}`, which the next stash renumbers.
      const stash = await stashOf();
      if (set.exitCode !== 0) {
        // Old git can fail after it has made the entry.
        if (stash !== '' && stash !== before) {
          void stashPushFailed(repository, vscode.l10n.t('Could not set your changes aside: {0}. The stash {1} was made all the same and may hold your changes staged; check the stash and the staged files before you pull again. Nothing was pulled.', gitReason(set), stash.slice(0, 12)), stash);
        } else void safeWindow.showErrorMessage(vscode.l10n.t('Could not set the changes aside: {0}.', gitReason(set)));
        return;
      }
      // `stash push` exits 0 having saved nothing when no path matched (a name git printed in a way
      // that cannot be read back); then the newest stash is somebody's older one, and naming it as
      // where the changes went would send them to apply the wrong work. Nothing set aside, no pull.
      if (stash === '' || stash === before) {
        void safeWindow.showErrorMessage(vscode.l10n.t('Nothing was set aside, so the pull was not run: git could not be given the names of the files in the way ({0}). Commit, stash or move them yourself.', files.join(', ')));
        return;
      }
      const stagedBefore = new Set(await staged());
      const pulled = await this.run(repository, request, { ticket: approved.ticket, step: 1, quiet: true });
      // From here each end names the entry. A pull that stopped leaves its operation open, and so can one that ended:
      // `--no-commit` leaves the merge open, and git exits 0 when an interactive rebase stops at an `edit`. An apply now
      // would go into it. `discarded`: the end of that rebase does not put the changes back.
      if (pulled.outcome !== 'blocked' && await keptWhileStopped(this.repositories, { root: repository.root, sha: stash, operation: vscode.l10n.t('the pull'), discarded: true }, pulled.outcome === 'ok', () => {
        if (pulled.outcome === 'failed') void safeWindow.showErrorMessage(vscode.l10n.t('Could not pull: {0}.', pulled.reason ?? ''));
      })) return;
      if (pulled.outcome === 'ok') {
        void safeWindow.showInformationMessage(vscode.l10n.t('Pulled {0}. Your discarded changes are in the stash {1}; `git stash apply {1}` brings them back.', `${request.remote}/${request.branch}`, stash));
      } else if (pulled.outcome === 'blocked') {
        void safeWindow.showErrorMessage(vscode.l10n.t('Could not pull: local changes to {0} would still be overwritten. The changes set aside are in the stash {1}.', overwrittenPaths(pulled.stderr).join(', '), stash));
      } else {
        // No operation is open, but a git stopped in `pre-merge-commit` leaves the merge result staged with no
        // `MERGE_HEAD`: the restore command can fail on it, and a commit would take it in as the user's own.
        const left = (await staged()).some((path) => !stagedBefore.has(path));
        const text = pulled.outcome === 'failed'
          ? vscode.l10n.t('Could not pull: {0}. The changes set aside are in the stash {1}.', pulled.reason ?? '', stash.slice(0, 12))
          : vscode.l10n.t('The pull was cancelled. The changes set aside are in the stash {0}.', stash.slice(0, 12));
        void offerKeptStash(this.repositories.git, repository, stash, {
          text: left ? `${text} ${vscode.l10n.t('The pull left files staged: check them before you commit or restore the changes.')}` : text,
          copy: restoreAsideCommand(repository.root, stash),
          drop: false,
        });
      }
      return;
    }

    // Smart: stash, pull, restore — named and popped by name, for the reason `stashAll`
    // records (REQ-SYN-022).
    const args = pullArgs(request);
    if (args === null) return;
    const named = stashMessage(repository.identity.label);
    // Review mode: setting aside and pulling on one page, and putting back shown as step 3
    // without a ticket (a stash pop, which no review level holds; its entry known only once step 1 made it).
    const approved = await this.approve(repository, request, [
      { title: message('Set your changes aside'), executable: 'git', argv: stashAllArgs(named), cwd: repository.root, network: false },
      this.pullStep(repository, request, args, true),
      putBackStep(repository.root, 'pull'),
    ], 'smart', repository.state.status.entries.filter((entry) => entry.unstaged !== 'ignored').map((entry) => entry.path));
    if (approved === 'cancel' || await this.refusedWhileOpen(repository)) return;
    const { pushed, ref } = await stashAll(this.repositories.git, repository, named, approved, undefined, check);
    if (check.signal.aborted) {
      changedMeanwhile(vscode.l10n.t('Pull'));
      return;
    }
    if (pushed.exitCode !== 0) {
      // Old git can fail after it has made the entry.
      void stashPushFailed(repository, ref
        ? vscode.l10n.t('Could not stash your changes: {0}. The stash {1} was made all the same and may hold your changes staged; check the stash and the staged files before you pull again. Nothing was pulled.', gitReason(pushed), ref.slice(0, 12))
        : vscode.l10n.t('Could not stash your changes: {0}. Nothing was pulled.', gitReason(pushed)), ref);
      return;
    }

    const pulled = await this.run(repository, request, { ticket: approved.ticket, step: 1 });
    if (ref && await keptWhileStopped(this.repositories, { root: repository.root, sha: ref, operation: vscode.l10n.t('the pull') }, pulled.outcome === 'ok')) return;
    const popped = await popStash(this.repositories.git, repository, ref, incomingMarksOf(repository));
    await this.repositories.rescan();
    if (popped.taken?.length) void sayTaken(repository, popped.taken);

    if (popped.kept && ref) {
      // The stash came back, but not all of it; the entry is kept and the user told what is missing.
      void offerKeptStash(this.repositories.git, repository, ref, popped.kept);
      return;
    }
    if (popped.exitCode !== 0) {
      // The changes are not lost — they are in the stash, and saying which entry is the
      // whole difference between a recoverable state and a frightening one. REQ-CNF-030's
      // sentence first, and the same source noted for Resolve Conflicts.
      const source = { kind: 'restore', operation: 'pull', from: `${request.remote}/${request.branch}` } as const;
      noteConflictSource(this.repositories, repository.root, source);
      void safeWindow.showWarningMessage(localise(message(
        '{0}. Your changes are still in {1}; run `git stash apply {1}` when the conflict is resolved. ({2})',
        localise(sourceFraming(source)), ref ?? 'stash@{0}', lastLine(popped.stderr),
      )));
      return;
    }
    this.output.info(`Smart pull finished: ${pulled.outcome}, changes restored.`);
  }
}

function titleOf(id: string): string {
  return PULL_OPTIONS.find((option) => option.id === id)?.title ?? id;
}
