import * as vscode from 'vscode';
import { mkdirSync, rmSync } from 'node:fs';
import {
  addCommitsPlan, cleanupPlan, worktreePath, copiesWarning, conflictReport,
  offerableRemoteBranches,
} from '../core/sync/publish';
import { branchListArgs, parseBranchRefs } from '../core/branches/popup';
import { lastLine } from '../core/git/delimited';
import { remoteBranchOf } from '../core/branches/manage';
import { localise } from '../l10n';
import { refuseWhenUntrusted, resolveRepository } from '../git/operations';
import type { Repository, RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';
import { askEither, askedIn, changedMeanwhile, titled } from '../notify/question';
import type { Asking } from '../core/question';
import { guard, remotesNow, unchanged, type Same } from '../commit/files-now';
import { message } from '../core/l10n/message';
import { describePublish } from '../core/review/describe';
import { touchesOf, type PlanStep, type Ticket } from '../core/review/plan';
import { createNonce } from '../core/log/csp';
import { planHooks, remoteUrl } from '../review/hooks';

/**
 * Add Commits to Remote Branch… (REQ-SYN-039).
 *
 * A detached temporary worktree at the remote branch, a cherry-pick into it, a push from its
 * `HEAD`, and a removal — the whole of it measured on git 2.55 before any of this was
 * written. The user's `HEAD`, working tree and refs are untouched throughout, which is what
 * makes it publishable onto a branch they have never checked out.
 *
 * **The worktree is the only structure in this specification that can outlive its command**,
 * so its removal is in a `finally` and runs on every exit path, cancellation included. The
 * cleanup order is load-bearing and was found by getting it wrong: `git worktree remove`
 * refuses a worktree mid-cherry-pick — *"contains modified or untracked files, use --force"* —
 * so the abort comes first, and then neither needs a `--force`.
 */
export class Publisher {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly storage: vscode.Uri,
    private readonly output: vscode.LogOutputChannel,
  ) {}

  /** The remote branches, as `origin/feature`, for the picker. */
  private async remoteBranches(repository: Repository): Promise<string[]> {
    const listed = await this.repositories.git.records(branchListArgs(), { cwd: repository.root });
    return offerableRemoteBranches(parseBranchRefs(listed.records));
  }

  async addCommits(commits: readonly string[], repository?: Repository, page?: Asking): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target || commits.length === 0) return;

    const branches = await this.remoteBranches(target);
    if (branches.length === 0) {
      void safeWindow.showWarningMessage(
        vscode.l10n.t('{0} has no remote branches to add to.', target.identity.label));
      return;
    }

    const picked = await vscode.window.showQuickPick(branches, {
      title: vscode.l10n.t('Add Commits to Remote Branch'),
      placeHolder: vscode.l10n.t('Select the branch the commits are copied onto'),
    });
    if (!picked) return;

    // By the known remote names, not the first slash.
    const split = remoteBranchOf(picked, await this.repositories.git.remoteNames(target.root));
    if (!split) return;
    const { remote, branch } = split;

    // REQ-SYN-039: said before the push, because "add commits" reads as "move my commits"
    // and the originals stay where they are.
    const ADD = 'Add Commits';
    const now = () => remotesNow(this.repositories.git, target.root, [`refs/remotes/${picked}`]);
    const asked = await now();
    const says = localise(copiesWarning(commits.length, picked));
    const confirmed = await askEither(page, askedIn(this.repositories.all, target.root,
      { ...titled(vscode.l10n.t('Add commits to {0}?', picked), says), message: says, buttons: [ADD], repository: { git: this.repositories.git, root: target.root } }));
    if (confirmed !== ADD) return;

    // REQ-ARC-041: this creates a directory and runs git in it; the executor's trust gate
    // covers the git half and not the `mkdir`, so the refusal is here.
    if (refuseWhenUntrusted('Adding commits to a remote branch', undefined, { git: this.repositories.git, root: target.root })) return;
    await this.run(target, { remote, branch, startPoint: picked, commits }, async (seen) => unchanged(asked, await now(), seen));
  }

  private async run(
    repository: Repository,
    request: { remote: string; branch: string; startPoint: string; commits: readonly string[] },
    /** Whether the remote branch is where it was when the user was asked. */
    same: Same,
  ): Promise<void> {
    const root = vscode.Uri.joinPath(this.storage, 'publish').fsPath;
    const worktree = worktreePath(root);
    const plan = addCommitsPlan({ ...request, worktree });
    const cleanup = cleanupPlan(worktree);

    // Review mode: the three steps and the cleanup that follows them on one page, before the
    // folder is made. The cleanup is listed twice: after the push (steps 3 and 4), and as the
    // recovery after a failed step, since a ticket's steps run once and in order.
    const git = this.repositories.git;
    const titles = {
      'add-worktree': message('Make a temporary worktree at {0}', request.startPoint),
      'cherry-pick': message('Copy the commits onto it'),
      push: message('Push them to {0}', request.startPoint),
      abort: message('Abort a cherry-pick left in it'),
      'remove-worktree': message('Remove the temporary worktree'),
    } as const;
    const stepOf = (step: (typeof plan)[number]): PlanStep => ({
      title: titles[step.kind],
      executable: 'git',
      argv: [...step.args],
      cwd: step.inWorktree ? worktree : repository.root,
      network: step.kind === 'push',
      ...(step.kind === 'abort' ? { tolerateFailure: true } : {}),
      ...(step.kind === 'cherry-pick' ? { mayBeFollowedBy: [{ when: message('a commit does not apply'), then: 'stops' as const }] } : {}),
    });
    const steps = [...plan, ...cleanup].map(stepOf);
    const ticket = await git.review({
      id: createNonce(),
      operation: 'publish',
      repository: { root: repository.root, label: repository.identity.label },
      steps,
      recovery: cleanup.map(stepOf),
      description: describePublish({ commits: request.commits.length, remote: request.remote, branch: request.branch }),
      touches: touchesOf([], {
        refs: [`refs/remotes/${request.startPoint}`],
        remote: { name: request.remote, url: await remoteUrl(git, repository.root, request.remote) },
        outside: [worktree],
        hooks: await planHooks(git, repository.root, steps),
      }),
    });
    if (ticket === 'cancel') return;

    mkdirSync(root, { recursive: true });
    let created = false;
    let failed = false;
    const check = guard(same);

    try {
      for (const [index, step] of plan.entries()) {
        const result = await git.run(step.args, {
          cwd: step.inWorktree ? worktree : repository.root,
          intent: 'mutate',
          review: { ticket, step: index },
          ...(index === 0 ? check : {}),
        });
        if (check.signal.aborted) {
          changedMeanwhile(vscode.l10n.t('Add Commits to Remote Branch'));
          return;
        }
        if (step.kind === 'add-worktree') created = result.exitCode === 0;
        if (result.exitCode === 0) continue;
        failed = true;

        // REQ-SYN-039: a conflict cancels and names the commit that would not apply. It is
        // never offered for resolution here — a merge into a branch the user has not checked
        // out is REQ-CNF-001's conflicts list with none of its context.
        void safeWindow.showErrorMessage(step.kind === 'cherry-pick'
          ? localise(conflictReport(await this.stoppedAt(worktree, request.commits), request.startPoint))
          : vscode.l10n.t('Could not add the commits: {0}', lastLine(result.stderr)));
        return;
      }
      this.output.info(`Added ${request.commits.length} commit(s) to ${request.startPoint}.`);
    } finally {
      // After the push, the cleanup steps of the plan; after a failed step, its recovery.
      const refused = created ? await this.cleanUp(worktree, repository, { ticket, from: failed ? steps.length : plan.length }) : null;
      if (refused !== null) {
        // Git would not remove it (something in it is modified or untracked), so neither does
        // this: what is in it stays, and the user is told where.
        this.output.info(`git worktree remove refused: ${refused}`);
        void safeWindow.showErrorMessage(vscode.l10n.t('Git kept the temporary worktree at {0}: something in it is modified or untracked. Look at it, delete the folder, then run Prune Worktrees to clear its record.', worktree));
      } else {
        // A worktree that was never created still leaves the directory `git worktree add`
        // may have made before failing. Nothing else writes here, so this is ours to remove.
        rmSync(worktree, { recursive: true, force: true });
      }
      await this.repositories.rescan();
    }
  }

  /** Which commit the cherry-pick stopped on, or the first, which is the honest fallback. */
  private async stoppedAt(worktree: string, commits: readonly string[]): Promise<string> {
    let head = '';
    const result = await this.repositories.git.run(['rev-parse', '--short', 'CHERRY_PICK_HEAD'], {
      cwd: worktree,
      probe: true,
      onStdout: (chunk) => (head += chunk),
    });
    return result.exitCode === 0 && head.trim() !== ''
      ? head.trim()
      : (commits[0] as string).slice(0, 7);
  }

  /**
   * Abort, then remove — in that order, and both without `--force`.
   *
   * Measured: removing first is refused while a cherry-pick is in progress, and the abort
   * exits 128 when there is nothing to abort, which is why its result is not checked.
   */
  /** Why git would not remove the worktree, or `null` once it is removed. */
  private async cleanUp(worktree: string, repository: Repository, approved: { ticket: Ticket; from: number }): Promise<string | null> {
    let refused: string | null = null;
    for (const [index, step] of cleanupPlan(worktree).entries()) {
      const result = await this.repositories.git.run(step.args, {
        cwd: step.inWorktree ? worktree : repository.root,
        intent: 'mutate',
        probe: true,
        review: { ticket: approved.ticket, step: approved.from + index },
      });
      if (step.kind === 'remove-worktree') refused = result.exitCode === 0 ? null : (lastLine(result.stderr) || `exit ${result.exitCode}`);
    }
    return refused;
  }
}
