import * as vscode from 'vscode';
import {
  pushArgs, outgoingArgs, parseOutgoing, commitLines, describePush, forcePushAllowed,
  forcePushConfirmation, rejectionChoices, isNonFastForward, rewrittenSincePush, rewrittenRejection,
  REJECTION_ACTIONS, PUSH_TAG_MODES, PUSH_TAG_MODE_LABELS, forceIfIncludesUnavailable, forceRefusal, forceRefusalMessage, trackingRefFor, upstreamArgs, hasUpstream, notCheckedOutRejection, rejectionReason, remoteLines,
  type PushRequest, type PushTagMode,
} from '../core/sync/push';
import { lastLine, progressLines, gitReason, withoutPeriod } from '../core/git/delimited';
import { parseVersion } from '../core/git/pathspec';
import { abortOn, refuseWhenUntrusted, resolveRepository, onCurrentBranch, runPush } from '../git/operations';
import { notInCurrentBranch } from '../core/rewrite/guard';
import { pushUpToRequest, pushUpToRange } from '../core/sync/publish';
import { read, protectedBranchPatterns, folderScope } from '../settings';
import { localise } from '../l10n';
import type { Updater } from './update';
import type { Repository, RepositoryManager } from '../repository/manager';
import { gitProgress, safeWindow } from '../notify/messages';
import { askEither, askedIn, changedMeanwhile } from '../notify/question';
import type { Asking } from '../core/question';
import { guard, remotesNow, unchanged } from '../commit/files-now';

/**
 * Push (REQ-SYN-030…036).
 *
 * Most of this is what happens before and after the push rather than the push: a review of
 * what would be sent, a force that is unavailable where it should be, and a rejection
 * answered with choices instead of git's raw refusal.
 */
/** A refused force push in git's words, with what the remote said (a hook's reason, case 12). */
function forcePushFailed(stderr: string): string {
  const reason = rejectionReason(stderr) ?? lastLine(stderr);
  const said = remoteLines(stderr);
  return said.length > 0
    ? vscode.l10n.t('Could not force push: {0}. The remote said: {1}.', withoutPeriod(reason), said.join(' / '))
    : vscode.l10n.t('Could not force push: {0}.', withoutPeriod(reason));
}

export class Pusher {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly updater: Updater,
    private readonly output: vscode.LogOutputChannel,
  ) {}

  /** REQ-SYN-033: each broken pattern reported on its own, and the rest still applied. */
  private patterns(repository: Repository): string[] {
    return protectedBranchPatterns(folderScope(repository), (problem) => this.output.warn(localise(problem)));
  }

  /** REQ-SYN-030: the commits a push would send, or git's reason when it could not list them. */
  private async outgoing(repository: Repository, range: string, notOn?: string): Promise<ReturnType<typeof parseOutgoing> | string> {
    const result = await this.repositories.git.records(outgoingArgs(range, notOn), { cwd: repository.root });
    return result.exitCode === 0 ? parseOutgoing(result.records) : gitReason(result);
  }

  /**
   * REQ-SYN-030: review before anything is sent, with the target ref editable.
   *
   * A quick pick rather than a webview: the requirement asks for the commits, the target
   * and a way to change it, and a webview would not earn its cost here.
   */
  private async review(
    repository: Repository,
    upTo?: { hash: string; abbreviated: string },
    named?: string | null,
  ): Promise<PushRequest | undefined> {
    const branch = named ?? repository.state.branch;
    if (!branch) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Cannot push from a detached HEAD — check out a branch first.'));
      return undefined;
    }

    const remotes = await this.repositories.git.remoteNames(repository.root);
    if (remotes.length === 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} has no remote to push to.', repository.identity.label));
      return undefined;
    }

    // The pushed branch's own upstream, which for a branch not checked out is not the state's.
    const upstream = await this.upstreamOf(repository, branch);
    const remote = remotes.length === 1
      ? remotes[0] as string
      : await vscode.window.showQuickPick(remotes, { title: vscode.l10n.t('Push {0}', branch), placeHolder: vscode.l10n.t('Select a remote') });
    if (!remote) return undefined;

    // REQ-SYN-032: no upstream means offering to set one, defaulting to on.
    const setUpstream = !hasUpstream(upstream);
    // REQ-SYN-038: the same review surface, over the ancestors of the chosen commit that the
    // target lacks — never the whole branch. `pushArgs` already spells `source:target`, so
    // this is a ref and not a second push path, which is what the requirement asks by name.
    // The commits the picked remote lacks, by its own
    // remote-tracking ref for this branch; the upstream only when it is that ref. Unknown: what
    // none of that remote's refs here has (a new branch's first push is not its whole history).
    const base = await this.knownRef(repository, await this.trackingRef(repository, remote, branch, branch));
    // The full name of the branch, which is what the push sends: git takes a tag of the short name first.
    const range = upTo
      ? (base ? pushUpToRange(base, upTo.hash) : upTo.hash)
      : base ? `${base}..refs/heads/${branch}` : `refs/heads/${branch}`;
    const listed = await this.outgoing(repository, range, base ? undefined : remote);
    const commits = typeof listed === 'string' ? [] : listed;

    const request: PushRequest = upTo
      ? { ...pushUpToRequest(remote, upTo.hash, branch), tagMode: 'off' }
      : { remote, branch, setUpstream, tagMode: 'off' };
    const described = () => (typeof listed === 'string' ? vscode.l10n.t('Could not list the commits: {0}', listed) : describePush(request, commits));
    const summary = described();

    const PUSH = '$(cloud-upload) Push';
    const CHANGE_TARGET = '$(edit) Change the target branch…';
    const TAGS = '$(tag) Push tags…';
    const UPSTREAM_ON = '$(pass-filled) Set the upstream';
    const UPSTREAM_OFF = '$(circle-large-outline) Set the upstream';
    // Rebuilt on every pass, so a row's detail says what the request is *now*: built once, the target
    // and tag mode keep the values they were first drawn with.
    const rows = (): vscode.QuickPickItem[] => [
      { label: PUSH, detail: described() },
      // REQ-SYN-032: offered, defaulting to on — a toggle, not a statement.
      ...(setUpstream
        ? [{ label: request.setUpstream ? UPSTREAM_ON : UPSTREAM_OFF, detail: `${remote}/${request.target ?? branch}` }]
        : []),
      { label: CHANGE_TARGET, detail: `Currently ${remote}/${request.target ?? branch}` },
      { label: TAGS, detail: PUSH_TAG_MODE_LABELS[request.tagMode ?? 'off'] },
      // The commits are what will go, listed to be read. Picking one is not "push": only the
      // Push row pushes, and it pushes the whole range shown here, not up to the row picked.
      ...(commits.length > 0
        ? [{ label: vscode.l10n.t('Commits'), kind: vscode.QuickPickItemKind.Separator } as vscode.QuickPickItem]
        : []),
      ...commits.map((commit) => ({ label: `    ${commit.hash}  ${commit.subject}`, description: '' })),
    ];

    for (;;) {
      const picked = await vscode.window.showQuickPick(rows(), {
        title: upTo
          ? vscode.l10n.t('Push All up to {0} — {1}', upTo.abbreviated, repository.identity.label)
          : vscode.l10n.t('Push {0} — {1}', branch, repository.identity.label),
        placeHolder: summary,
      });
      if (!picked) return undefined;

      if (picked.label === PUSH) return request;
      if (picked.label === UPSTREAM_ON || picked.label === UPSTREAM_OFF) {
        request.setUpstream = !request.setUpstream;
        continue;
      }
      if (picked.label === CHANGE_TARGET) {
        const target = await safeWindow.showInputBox({
          title: vscode.l10n.t('Target branch at the remote'),
          value: request.target ?? branch,
          validateInput: (value) => (value.trim() === '' ? 'A branch is required' : undefined),
        });
        if (target) request.target = target.trim();
        continue;
      }
      if (picked.label === TAGS) {
        const mode = await vscode.window.showQuickPick(
          PUSH_TAG_MODES.map((id) => ({ label: PUSH_TAG_MODE_LABELS[id], id })),
          { title: vscode.l10n.t('Push tags') },
        );
        if (mode) request.tagMode = mode.id as PushTagMode;
        continue;
      }
      // A commit row: read, not acted on. The review comes back.
    }
  }

  /** `branch`: the local branch to push; absent or null, the checked-out one. */
  async push(repository?: Repository, force = false, branch?: string | null, page?: Asking): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return;
    if (refuseWhenUntrusted('Push', undefined, { git: this.repositories.git, root: target.root })) return;

    // REQ-SYN-033: refused *before* the review, not after. Making someone choose a remote
    // and a target ref for a push that was never going to be allowed is a refusal that
    // wastes their time to deliver, and it hides the reason behind two dialogs.
    if (force && !this.forceAllowedOn(target, branch ?? target.state.branch)) return;

    const request = await this.review(target, undefined, branch);
    if (!request) return;

    // Checked again against the *target* ref, which the review may have changed.
    if (force && !this.forceAllowedOn(target, request.target ?? request.branch)) return;
    const agreed = force ? await this.confirmForce(target, request, page) : undefined;
    if (agreed === false) return;
    await this.send(target, { ...request, force, ...agreed?.how }, page, agreed?.same);
  }

  /**
   * REQ-SYN-038: send this commit and its ancestors, and leave the later ones unpushed.
   *
   * Everything here is `push()`'s: REQ-SYN-030's review, REQ-SYN-033's protected patterns,
   * REQ-SYN-036's rejection handling and the Git console record. What differs is one refspec,
   * and it is built in the pure layer beside the transcript it was measured from.
   */
  async pushUpTo(hash: string, repository?: Repository, page?: Asking): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return;
    if (refuseWhenUntrusted('Push', undefined, { git: this.repositories.git, root: target.root })) return;
    // `<hash>:refs/heads/<branch>` of a commit off the branch goes through as a fast-forward; the Log
    // menu's check is not on the palette's or a keybinding's way here.
    if (!(await onCurrentBranch(this.repositories.git, target, hash))) {
      void safeWindow.showWarningMessage(localise(notInCurrentBranch(hash.slice(0, 8))));
      return;
    }

    const request = await this.review(target, { hash, abbreviated: hash.slice(0, 7) });
    if (!request) return;
    await this.send(target, request, page);
  }

  /** REQ-SYN-033: unavailable, not merely warned about — and it says why. */
  private forceAllowedOn(repository: Repository, branch: string | null): boolean {
    if (forcePushAllowed(branch, this.patterns(repository))) return true;
    void safeWindow.showErrorMessage(
      `${branch} is a protected branch, so force push is not available. ` +
        'Change `gongjubao.protectedBranches` if that is wrong.',
    );
    return false;
  }

  /**
   * REQ-SYN-035: named confirmation before anything is overwritten. After a yes: `same`, whether the pushed branch, what is known
   * of the remote's and the URLs are still as the question had them, and `how`, the kind of force that the question named.
   */
  private async confirmForce(repository: Repository, request: PushRequest, page: Asking | undefined): Promise<false | { same: () => Promise<boolean>; how: Pick<PushRequest, 'safeForce' | 'expected'> }> {
    const safe = read<boolean>('useSafeForcePush', folderScope(repository)) ?? true;
    // A git too old for `--force-if-includes`: said before the question, not as an unknown option after it.
    const unavailable = safe ? forceIfIncludesUnavailable(parseVersion(await this.repositories.git.text(['--version'], { cwd: repository.root }))) : null;
    if (unavailable) {
      void safeWindow.showErrorMessage(localise(unavailable));
      return false;
    }
    const git = this.repositories.git;
    const target = request.target ?? request.branch;
    const source = request.commit ? request.branch : `refs/heads/${request.branch}`;
    // By git's mapping of the remote's branch to a tracking ref, not an assumed one.
    const remoteRef = await this.trackingRef(repository, request.remote, request.branch, target);
    // Also the ref that is not there yet: a fetch while the question is open can make it, with commits that the question did not list.
    const now = () => remotesNow(git, repository.root, [source, `refs/remotes/${request.remote}/${target}`, ...(remoteRef ? [remoteRef] : [])]);
    // Before the list is read: a fetch between the two then makes the lease refuse.
    const there = remoteRef ? (await git.textOrNull(['rev-parse', '--verify', '-q', '--end-of-options', remoteRef], { cwd: repository.root }))?.trim() : undefined;
    const expected = safe ? undefined : there;
    const asked = await now();
    const dropped = remoteRef ? await this.droppedCommits(repository, source, remoteRef) : [];
    if (asked === undefined || dropped === null) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Force Push was not started: git could not read which commits it would drop. Nothing was changed.'));
      return false;
    }
    const says = localise(forcePushConfirmation(request.remote, target, safe, expected !== undefined));
    const drops = !there ? vscode.l10n.t('The state of {0} is not known here, so the commits that this push would drop cannot be listed.', `${request.remote}/${target}`)
      : dropped.length > 0 ? vscode.l10n.t('Commits on {0} that this push would drop:', `${request.remote}/${target}`) : '';
    const picked = await askEither(page, askedIn(this.repositories.all, repository.root, {
      message: says,
      ...(drops ? { detail: [drops, ...dropped].join('\n') } : {}),
      page: { title: vscode.l10n.t('Force push {0} to {1}?', target, request.remote), text: [says, drops].filter(Boolean).join('\n\n'), list: dropped },
      buttons: ['Force Push'],
      repository: { git, root: repository.root },
    }));
    return picked === 'Force Push' && { same: async () => unchanged(asked, await now()), how: { safeForce: safe, ...(expected ? { expected } : {}) } };
  }

  /**
   * The commits the remote has, as last fetched, that the pushed branch does not: what a force
   * push would drop from it. Empty when none are known, null when git could not read them.
   */
  private async droppedCommits(repository: Repository, source: string, remoteRef: string): Promise<string[] | null> {
    const git = this.repositories.git;
    const cwd = repository.root;
    // An upstream that is not there any more has no commits to drop.
    if ((await git.textOrNull(['for-each-ref', '--format=%(refname)', '--end-of-options', remoteRef], { cwd }))?.trim() === '') return [];
    const out = await git.textOrNull(['log', '--format=%h%x00%s', '-z', '--max-count=11', '--end-of-options', `${source}..${remoteRef}`, '--'], { cwd });
    if (out === null) return null;
    const lines = commitLines(out);
    return lines.length > 10 ? [...lines.slice(0, 10), '…'] : lines;
  }

  /** `branch`'s upstream as `upstreamArgs` reads it, or `''` when it has none or none can be read. */
  private async upstreamOf(repository: Repository, branch: string): Promise<string> {
    const args = upstreamArgs(branch);
    return args ? (await this.repositories.git.textOrNull(args, { cwd: repository.root })) ?? '' : '';
  }

  /** `ref`, or null when it is not there. */
  private async knownRef(repository: Repository, ref: string | null): Promise<string | null> {
    return ref !== null && (await this.repositories.git.textOrNull(['rev-parse', '--verify', '-q', '--end-of-options', ref], { cwd: repository.root })) !== null ? ref : null;
  }

  /** `remote`'s `refs/heads/<target>` as a remote-tracking ref here (`trackingRefFor`), or null. It can be not there yet. */
  private async trackingRef(repository: Repository, remote: string, branch: string, target: string): Promise<string | null> {
    const upstream = await this.upstreamOf(repository, branch);
    const fetch = (await this.repositories.git.textOrNull(['config', '--get-all', '--end-of-options', `remote.${remote}.fetch`], { cwd: repository.root })) ?? '';
    return trackingRefFor(upstream, remote, target, fetch);
  }

  /** `same`: what the question before a force push was about is still so; checked in the job of the push. */
  private async send(repository: Repository, request: PushRequest, page: Asking | undefined, same?: () => Promise<boolean>): Promise<void> {
    const argv = pushArgs(request);
    const check = same && guard(same);

    // Git's lines, the seconds, Show Output, and what it waits for behind another command.
    const result = await gitProgress(
      { title: vscode.l10n.t('Pushing {0} to {1}', request.branch, request.remote), cancellable: true },
      async (progress, token) =>
        runPush(this.repositories.git, argv, {
          cwd: repository.root,
          intent: 'mutate',
          ...check,
          signal: check ? AbortSignal.any([abortOn(token), check.signal]) : abortOn(token),
          onWait: progress.wait,
          onStderr: progressLines(progress.say),
        }),
    );

    await this.repositories.rescan();
    // A Cancel after git finished cancels nothing (the executor keeps its result): reported below as made. A Cancel
    // that stopped git after it had sent the commits did not undo what the remote did with them. Git did not get to
    // move the tracking ref or set the upstream then, so the message does not claim either. A fetch is named only when it
    // reads the URL that was pushed to.
    if (result.afterCancel === 'pushed') {
      void safeWindow.showInformationMessage(result.fetchShows
        ? vscode.l10n.t('Pushed {0} to {1}. Cancel came too late to stop it. Fetch to see the push here.', request.branch, request.remote)
        : vscode.l10n.t('Pushed {0} to {1}. Cancel came too late to stop it.', request.branch, request.remote));
      return;
    }
    if (result.afterCancel === 'unknown') {
      void safeWindow.showWarningMessage(result.fetchShows
        ? vscode.l10n.t('The push was cancelled, but {0} may already have the commits. Fetch to find out.', request.remote)
        : vscode.l10n.t('The push was cancelled, but {0} may already have the commits.', request.remote));
      return;
    }
    if (check?.signal.aborted) {
      changedMeanwhile('Force Push');
      return;
    }
    // Stopped before that: nothing was pushed, and nothing is said.
    if (result.cancelled && result.exitCode !== 0) return;
    if (result.exitCode === 0) {
      void safeWindow.showInformationMessage(
        request.setUpstream
          ? vscode.l10n.t('Pushed {0} to {1}, and set it as the upstream.', request.branch, request.remote)
          : vscode.l10n.t('Pushed {0} to {1}.', request.branch, request.remote),
      );
      return;
    }

    // A refused force push says why, and is never answered with the update-or-force
    // question, which offered the same force push again (a remote's own
    // receive.denyNonFastForwards gives `[remote rejected] … (non-fast-forward)`, and looped).
    if (request.force) {
      const refused = forceRefusal(result.stderr);
      void safeWindow.showErrorMessage(refused
        ? localise(forceRefusalMessage(refused, request.remote, request.target ?? request.branch))
        : forcePushFailed(result.stderr));
      return;
    }
    if (isNonFastForward(result.stderr)) {
      await this.handleRejection(repository, request, page);
      return;
    }
    void safeWindow.showErrorMessage(vscode.l10n.t('Could not push: {0}.', gitReason(result)));
  }

  /**
   * REQ-SYN-036: a rejection is a question, not an error.
   *
   * Update is always offered and always first; force is absent entirely on a protected
   * branch. Nothing here forces without being asked — the requirement forbids that "under
   * any setting", and no setting updates without asking either (there is no `autoUpdateIfPushRejected`).
   */
  /**
   * Update the rejected repository, and push again only if that worked.
   *
   * It updated every repository and pushed again whatever happened, so a failed pull was
   * followed by a second rejection. The update's own notification says why it failed.
   */
  private async updateThenRetry(repository: Repository, request: PushRequest, page: Asking | undefined): Promise<void> {
    const results = await this.updater.update(repository);
    if (results.length === 0 || results.some((result) => result.error !== undefined)) {
      this.output.warn(`Not retrying the push of ${request.branch}: the update did not succeed.`);
      return;
    }
    await this.send(repository, request, page);
  }

  /** Set by `activate`: whether a Modify or Drop was let rewrite `branch` while its upstream was at `tracking`. */
  rewrotePushed: ((root: string, branch: string, tracking: string) => boolean) | undefined;

  /**
   * Whether the rejection is a Modify's or Drop's rewrite of what was pushed (`rewrittenSincePush`).
   * ponytail: only rewrites this extension was let make; an amend or a reset of a pushed commit keeps Update and
   * Retry.
   */
  private async rewritten(repository: Repository, request: PushRequest): Promise<boolean> {
    if (request.commit || !this.rewrotePushed) return false;
    const git = this.repositories.git;
    const cwd = repository.root;
    const ref = await this.trackingRef(repository, request.remote, request.branch, request.target ?? request.branch);
    const tracking = ref === null ? null : (await git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', ref], { cwd }))?.trim() || null;
    if (tracking === null || !this.rewrotePushed(repository.root, request.branch, tracking)) return false;
    const contained = (await git.run(['merge-base', '--is-ancestor', '--end-of-options', tracking, `refs/heads/${request.branch}`], { cwd })).exitCode === 0;
    const reflog = (await git.textOrNull(['reflog', 'show', '--format=%H', '--end-of-options', `refs/heads/${request.branch}`], { cwd })) ?? '';
    return rewrittenSincePush(reflog, tracking, contained);
  }

  private async handleRejection(repository: Repository, request: PushRequest, page: Asking | undefined): Promise<void> {
    const forced = async () => {
      if (!this.forceAllowedOn(repository, target)) return;
      const agreed = await this.confirmForce(repository, request, page);
      if (agreed) await this.send(repository, { ...request, force: true, ...agreed.how }, page, agreed.same);
    };
    const target = request.target ?? request.branch;
    // After a Modify or Drop of a pushed commit, Update and Retry would undo the rewrite.
    if (await this.rewritten(repository, request)) {
      const force = rejectionChoices(target, this.patterns(repository)).filter((choice) => choice === REJECTION_ACTIONS.force);
      const picked = await safeWindow.showWarningMessage(localise(rewrittenRejection(request.branch, request.remote, target)), ...force);
      if (picked === REJECTION_ACTIONS.force) await forced();
      return;
    }
    // Push All up to Here sends a commit of the checked-out branch (`pushUpTo`).
    const checkedOut = request.commit === true || request.branch === repository.state.branch;
    const choices = rejectionChoices(target, this.patterns(repository), checkedOut);

    const picked = await safeWindow.showWarningMessage(
      checkedOut
        ? vscode.l10n.t('{0} has commits {1} does not. Update and try again, or leave it as it is.', request.remote, request.branch)
        : localise(notCheckedOutRejection(request.remote, request.branch, choices.includes(REJECTION_ACTIONS.force))),
      ...choices,
    );

    if (picked === REJECTION_ACTIONS.update) {
      await this.updateThenRetry(repository, request, page);
      return;
    }
    if (picked === REJECTION_ACTIONS.force) await forced();
  }
}
