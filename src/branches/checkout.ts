import * as vscode from 'vscode';
import {
  checkoutArgs, localNameFor, divergedLocalMessage, detachedWarning,
  worktreeConflictMessage, worktreeHolding,
  DIVERGED_CHOICES, DETACHED_CHOICES,
} from '../core/branches/checkout';
import { localise } from '../l10n';
import { message } from '../core/l10n/message';
import { samePath } from '../core/repository/discovery';
import { localChangePrompt, overwrittenPaths } from '../core/sync/pull';
import { askLocalChanges, localChangeDiffs } from '../git/local-changes';
import {
  switchFiles, defaultChoice, switchPlan, shownCommands, pastedCommands, stepComment, diffHunks, ignoredStashArgs,
  type ChangedFile, type SwitchChoice, type SwitchDiffView, type SwitchStep,
} from '../core/branches/switch-page';
import type { SwitchPage } from './switch-page';
import { diskText } from '../diff/local-files';
import type { FileEntry } from '../core/repository/status';
import { failed, gitReason, withoutPeriod } from '../core/git/delimited';
import { stashAll, stashAllArgs, popStash, openOperation, offerKeptStash, resolveRef, noteConflictSource, stashPushFailed } from '../git/operations';
import { stashMessage } from '../core/sync/update';
import { describeCheckout } from '../core/review/describe';
import { touchesOf, putBackStep, type PlanStep, type Ticket } from '../core/review/plan';
import { displayCommandLine, visibleOnOneLine } from '../core/review/quote';
import { copyCommands } from '../notify/copy-command';
import { createNonce } from '../core/log/csp';
import { planHooks } from '../review/hooks';
import { sourceFraming } from '../core/conflicts/framing';
import {
  branchListArgs, parseBranchRefs, createOffer, switchableRefs, sectionOf,
} from '../core/branches/popup';
import { branchNameProblem, createArgs } from '../core/branches/create';
import type { Repository, RepositoryManager } from '../repository/manager';
import { resolveRepository } from '../git/operations';
import { safeWindow, viewProgress, STATE_VIEWS } from '../notify/messages';
import type { Asking } from '../core/question';
import { askEither, changedMeanwhile, titled, type EitherQuestion } from '../notify/question';
import { diskNow, guard, headNow, refsNow, repositoryNow, revisionNow, runUnchanged, unchanged, type Same } from '../commit/files-now';
import { notOptions } from '../core/git/invocation';

/** What a checkout came to: `changed` when its question was about another state than the one of now, and nothing ran.
 * `stopped`: the same for an operation in progress that began meanwhile, which is said already. */
type Outcome = 'done' | 'changed' | 'stopped' | undefined;

/**
 * Checking out (REQ-BRN-020…024).
 *
 * Every branch of this is a question the user is asked instead of an error they are shown:
 * a remote branch becomes a tracking branch, a diverged local one is a choice, a tag says
 * what a detached HEAD is, a busy worktree is named, and a dirty tree gets the same
 * three-way question pull uses.
 */
export class Checkout {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly output: vscode.LogOutputChannel,
    /** REQ-BRN-025: the page the modal's Show Files (N)… opens; absent, the modal's quick file list. */
    private readonly page?: SwitchPage,
  ) {}

  /**
   * A git run that switches the working tree, under the views' busy bar from the 300 ms clock (DESIGN
   * §8.1): on a large repository the switch itself is the long wait, before any refresh.
   */
  private switching(argv: Parameters<RepositoryManager['git']['run']>[0], options: Parameters<RepositoryManager['git']['run']>[1]) {
    return viewProgress(STATE_VIEWS, this.repositories.git.run(argv, options));
  }

  /**
   * What a question before the checkout is about: HEAD, the operation in progress, the commit of `ref`, and the local
   * branch with its upstream. The answer counts only while this is the same.
   */
  private async asked(repository: Repository, ref: string, local: string): Promise<Same> {
    const { git } = this.repositories;
    const read = async () => {
      const [head, refs, target] = await Promise.all([
        headNow(git, repository.root), refsNow(git, repository.root, [`refs/heads/${local}`]),
        revisionNow(git, repository.root, ref),
      ]);
      // No commit is an answer too: git then says what is wrong with `ref`.
      return head === undefined || refs === undefined ? undefined : { ...head, ...refs, ...target };
    };
    const before = await read();
    return async (seen) => unchanged(before, await read(), seen);
  }

  private async exists(repository: Repository, ref: string): Promise<boolean> {
    const result = await this.repositories.git.run(
      ['show-ref', '--verify', '--quiet', '--end-of-options', `refs/heads/${ref}`],
      { cwd: repository.root },
    );
    return result.exitCode === 0;
  }

  /** REQ-BRN-024: which worktree already has this branch, if any. */
  private async worktreeFor(repository: Repository, branch: string): Promise<string | null> {
    const porcelain = await this.repositories.git.text(['worktree', 'list', '--porcelain'], { cwd: repository.root });
    const holder = worktreeHolding(porcelain, branch);
    // This worktree holding it is not a conflict — it is where we are.
    return holder === null || samePath(holder, repository.root) ? null : holder;
  }

  /**
   * REQ-BRN-020…024: check out a branch, tag or hash, asking rather than failing. `done`: the repositories where the same
   * checkout was done before; after `changed` and `stopped`, which are said here, the caller
   * goes on to no other one.
   */
  async checkout(ref: string, repository?: Repository, options: { isBranch?: boolean; page?: Asking | undefined; done?: readonly string[] } = {}): Promise<Outcome> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return undefined;
    const outcome = await this.checkoutIn(target, ref, options);
    if (outcome === 'changed') changedMeanwhile(vscode.l10n.t('Checkout'), { repository: target.identity.label, done: options.done ?? [] });
    return outcome;
  }

  private async checkoutIn(target: Repository, ref: string, options: { isBranch?: boolean; page?: Asking | undefined }): Promise<Outcome> {
    // What is not a commit is refused here, by name, before any page or command. Checkout Tag
    // or Revision takes free text, and a file name there was `checkout <path>`. A name beginning with `-` cannot
    // reach `checkout` safely on git 2.25 to 2.29 at all (`notOptions`).
    const isOption = (name: string): boolean => {
      if (name.startsWith('-')) void safeWindow.showErrorMessage(vscode.l10n.t('Cannot check out {0}: it begins with "-", so git would read it as an option.', name));
      return name.startsWith('-');
    };
    if (isOption(ref)) return undefined;
    if (!options.isBranch && (await this.repositories.git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { cwd: target.root })) === null) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Cannot check out {0}: it is not a branch, tag or commit.', ref));
      return undefined;
    }

    // REQ-BRN-020: `origin/foo` checks out as the local `foo`, when there is one.
    const local = localNameFor(ref, await this.repositories.git.remoteNames(target.root));
    if (local !== null && isOption(local)) return undefined;

    // REQ-BRN-024 first: a branch checked out elsewhere cannot be checked out here, and
    // the useful answer is the path, not git's refusal. Of a remote branch, the local one is
    // what would be checked out: asked about `origin/foo` itself, no worktree ever held it.
    const { page } = options;
    const asked = await this.asked(target, ref, local ?? ref);
    /** Set by a question. Without one there is nothing to compare. */
    let same: Same | undefined;
    const holder = await this.worktreeFor(target, local ?? ref);
    if (holder) {
      const open = vscode.l10n.t('Open That Worktree');
      const picked = await askEither(page, {
        repository: { git: this.repositories.git, root: target.root },
        message: localise(worktreeConflictMessage(ref, holder)),
        page: { title: vscode.l10n.t('Check out {0}?', ref), text: localise(worktreeConflictMessage(ref, holder)) },
        buttons: [open], safe: open, sign: 'question',
      });
      if (picked === open) await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(holder), { forceNewWindow: true });
      return undefined;
    }

    // REQ-BRN-020: `origin/foo` with no local `foo` becomes a tracking branch, because the
    // alternative is a detached HEAD at a remote-tracking ref — a state almost nobody wants
    // and few recognise.
    if (local !== null) {
      if (!(await this.exists(target, local))) {
        return this.run(target, { ref, createTracking: { local, remote: ref } }, { page, same });
      }
      const [here, there] = await Promise.all([
        resolveRef(this.repositories.git, target.root, local),
        resolveRef(this.repositories.git, target.root, ref),
      ]);
      if (here !== there) {
        const checkoutExisting = vscode.l10n.t(DIVERGED_CHOICES.checkoutExisting);
        const reset = vscode.l10n.t(DIVERGED_CHOICES.reset);
        same ??= asked;
        const picked = await askEither(page, {
          repository: { git: this.repositories.git, root: target.root },
          message: localise(divergedLocalMessage(local, ref)),
          page: {
            title: vscode.l10n.t('Which {0}?', local),
            text: vscode.l10n.t('{0} already exists and is not at the same commit as {1}.', local, ref),
            choices: { hints: [vscode.l10n.t('Nothing changes in it.'), vscode.l10n.t('Commits only it has are lost.')], confirm: vscode.l10n.t('Check Out') },
          },
          buttons: [checkoutExisting, reset], safe: checkoutExisting, sign: 'question',
        });
        if (picked === checkoutExisting) {
          return this.run(target, { ref: local, branch: true }, { page, same });
        }
        if (picked !== reset) return undefined;
        // Review mode: the reset and the checkout on one page and one ticket. git refuses
        // `branch --force` on the branch it is on, so that one is reset where it stands, with
        // `--keep`: it refuses rather than lose a local change the move would overwrite.
        return this.run(target, { ref: local, branch: true }, { page, same }, {
          title: message('Move {0} to {1}', local, ref),
          executable: 'git',
          argv: local === target.state.branch
            ? ['reset', '--keep', ...notOptions(ref), '--']
            : ['branch', '--force', '--end-of-options', local, ref],
          cwd: target.root,
          network: false,
        });
      }
      return this.run(target, { ref: local, branch: true }, { page, same });
    }

    // REQ-BRN-023: a tag or a hash detaches HEAD, and that is worth a sentence first.
    const branch = options.isBranch === true || await this.exists(target, ref);
    if (!branch) {
      const createBranch = vscode.l10n.t(DETACHED_CHOICES.createBranch);
      const detach = vscode.l10n.t(DETACHED_CHOICES.detach);
      same ??= asked;
      const picked = await askEither(page, {
        repository: { git: this.repositories.git, root: target.root },
        message: localise(detachedWarning(ref)),
        page: { title: vscode.l10n.t('Check out {0}?', ref), text: localise(detachedWarning(ref)) },
        buttons: [createBranch, detach], safe: createBranch, sign: 'question',
      });
      if (picked === createBranch) {
        await vscode.commands.executeCommand('gongjubao.createBranch', ref);
        return undefined;
      }
      if (picked !== detach) return undefined;
    }

    return this.run(target, { ref, branch }, { page, same });
  }

  /** REQ-BRN-023: check out anything git accepts as a revision. */
  /**
   * REQ-TW-017: the branch control on a repository row.
   *
   * One step, deliberately. `BranchPopup.show` is the *rich* popup — favourites, grouping,
   * tags, and a second menu of actions once a branch is chosen — which is REQ-BRN-010 and a
   * different question. This one answers "put me on that branch", and the requirement's
   * second half: a name that matches nothing offers to create it, rather than saying no.
   */
  async switchBranch(repository?: Repository, page?: Asking): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return;

    const listed = await this.repositories.git.records(branchListArgs(), { cwd: target.root });
    if (listed.exitCode !== 0) {
      void safeWindow.showErrorMessage(
        vscode.l10n.t('Could not list branches: {0}.', gitReason(listed)),
      );
      return;
    }
    const refs = switchableRefs(parseBranchRefs(listed.records));
    const locals = refs.filter((ref) => sectionOf(ref) !== 'remote').map((ref) => ref.name);
    const remotes = refs
      .filter((ref) => sectionOf(ref) === 'remote')
      .map((ref) => ref.name.slice(ref.name.indexOf('/') + 1));

    interface Item extends vscode.QuickPickItem { readonly ref?: string; readonly create?: string }
    const branchItems: Item[] = refs.map((ref) => ({
      label: ref.name,
      description: ref.current ? vscode.l10n.t('current') : ref.track,
      iconPath: new vscode.ThemeIcon(sectionOf(ref) === 'remote' ? 'cloud' : 'git-branch'),
      ref: ref.name,
    }));

    const picker = vscode.window.createQuickPick<Item>();
    picker.title = vscode.l10n.t('Switch branch — {0}', target.identity.label);
    picker.placeholder = vscode.l10n.t('Select a branch, or type a new name to create one');
    picker.items = branchItems;

    // The create entry is rebuilt as the user types, and only when the name is one that
    // does not exist and git would accept — see `createOffer`. It goes after the branches, never
    // before: the extension host names items by their index in the latest list, and an Enter the
    // window sent against the list before the last key arrives with that list's index. With the
    // entry first every branch's index moved as it came and went, and a typed `typed-switch`
    // accepted at once switched to `main` (E2E-TW-017).
    const offer = (typed: string): Item | undefined => {
      const name = createOffer(typed, locals, (candidate) =>
        branchNameProblem(candidate, { existing: locals, remotes }) === null);
      return name === null
        ? undefined
        : { label: vscode.l10n.t('Create branch {0}', name), iconPath: new vscode.ThemeIcon('add'), create: name };
    };
    picker.onDidChangeValue((typed) => {
      const create = offer(typed);
      picker.items = create ? [...branchItems, create] : branchItems;
    });

    const chosen = await new Promise<Item | undefined>((resolve) => {
      // An Enter the window sent before its list had the create entry selects nothing; the typed
      // name is still the one the user means (E2E-TW-017's second case).
      picker.onDidAccept(() => resolve(picker.selectedItems[0] ?? offer(picker.value)));
      picker.onDidHide(() => resolve(undefined));
      picker.show();
    });
    picker.dispose();
    if (!chosen) return;

    if (chosen.create !== undefined) {
      const result = await this.switching(createArgs({ name: chosen.create, checkout: true }), { cwd: target.root, intent: 'mutate' });
      if (failed(result)) {
        void safeWindow.showErrorMessage(
          vscode.l10n.t('Could not create {0}: {1}.', chosen.create, gitReason(result)),
        );
      }
      await this.repositories.rescan();
      return;
    }
    if (chosen.ref) await this.checkout(chosen.ref, target, { isBranch: true, page });
  }

  async checkoutRevision(repository?: Repository, page?: Asking): Promise<void> {
    const target = await resolveRepository(this.repositories, repository);
    if (!target) return;
    const ref = await safeWindow.showInputBox({
      title: vscode.l10n.t('Checkout Tag or Revision'),
      prompt: vscode.l10n.t('Enter reference (branch, tag) name or commit hash:'),
      validateInput: (value) => (value.trim() === '' ? 'A reference is required' : undefined),
    });
    if (ref) await this.checkout(ref.trim(), target, { page });
  }

  /** The checkout as a plan step: what a reviewer sees, and what the ticket holds it to. */
  private checkoutStep(repository: Repository, request: Parameters<typeof checkoutArgs>[0], setAside: boolean): PlanStep {
    return {
      title: message('Check out {0}', request.ref),
      executable: 'git',
      argv: checkoutArgs(request),
      cwd: repository.root,
      network: false,
      ...(setAside ? {} : { mayBeFollowedBy: [{ when: message('git refuses because local changes would be overwritten'), then: 'asks' as const }] }),
    };
  }

  /**
   * Review mode: one page for the checkout and what is set aside around it, and its ticket;
   * `'cancel'` when declined. At review level none the ticket is issued without a page.
   */
  private async approve(repository: Repository, request: Parameters<typeof checkoutArgs>[0], steps: PlanStep[], setAside?: 'smart' | 'force', resetTo?: string): Promise<Ticket | 'cancel'> {
    const git = this.repositories.git;
    const create = request.createTracking?.local;
    return git.review({
      id: createNonce(),
      operation: 'checkout',
      repository: { root: repository.root, label: repository.identity.label },
      steps,
      description: describeCheckout({ ref: request.ref, command: checkoutArgs(request)[0] as 'switch' | 'checkout', ...(create ? { create } : {}), ...(setAside ? { setAside } : {}), ...(resetTo ? { resetTo } : {}) }),
      // The files set aside, where any are (an ignored one stays: `stash push -u` leaves it); what the checkout itself
      // changes is git's to say.
      touches: touchesOf(setAside ? repository.state.status.entries.filter((entry) => entry.unstaged !== 'ignored').map((entry) => entry.path) : [], {
        refs: ['HEAD', ...(create ? [`refs/heads/${create}`] : []), ...(resetTo ? [`refs/heads/${request.ref}`] : []), ...(setAside ? ['refs/stash'] : [])],
        hooks: await planHooks(git, repository.root, steps),
      }),
    });
  }

  private async run(
    repository: Repository,
    request: Parameters<typeof checkoutArgs>[0],
    /** `page` asks what the checkout itself brings up; `same`: whether what was asked before it is unchanged. */
    { page, same = async () => true }: { page: Asking | undefined; same: Same | undefined },
    /** REQ-BRN-020's "reset": the local branch moved to the remote one first, on the same page. */
    reset?: PlanStep,
  ): Promise<Outcome> {
    const ticket = await this.approve(repository, request, [...(reset ? [reset] : []), this.checkoutStep(repository, request, false)],
      undefined, reset ? reset.argv.at(-1) : undefined);
    if (ticket === 'cancel') return undefined;
    if (reset) {
      // A refused reset stops here and says why. Otherwise the checkout follows whatever its
      // exit, and on the current branch that checkout succeeds at doing nothing, in silence.
      const moved = await viewProgress(STATE_VIEWS, runUnchanged(this.repositories.git, reset.argv, { cwd: repository.root, review: { ticket, step: 0 } }, same));
      if (moved === null) return 'changed';
      if (moved.exitCode !== 0) {
        await this.repositories.rescan();
        if (!moved.cancelled) {
          // git's first line is the reason (`error: Entry 'a' not uptodate. Cannot merge.`), the
          // last only its consequence; the rest is a click away in the Git console.
          const lines = moved.stderr.split('\n').map((line) => line.trim()).filter(Boolean);
          const reason = withoutPeriod(lines[0] ?? gitReason(moved));
          const logs = vscode.l10n.t('Show Git Console');
          const picked = await safeWindow.showErrorMessage(
            vscode.l10n.t('Could not reset {0} to {1}: {2}.', request.ref, reset.argv.at(-2) as string, reason), ...(lines.length > 1 ? [logs] : []));
          if (picked === logs) await vscode.commands.executeCommand('gongjubao.showConsole');
        }
        return undefined;
      }
    }
    const options = { cwd: repository.root, intent: 'mutate', review: { ticket, step: reset ? 1 : 0 } } as const;
    // After a reset the branch is at another commit than the question had, by that reset.
    const result = reset ? await this.switching(checkoutArgs(request), options)
      : await viewProgress(STATE_VIEWS, runUnchanged(this.repositories.git, checkoutArgs(request), options, same));
    await this.repositories.rescan();
    if (result === null) return 'changed';
    if (result.exitCode === 0) return 'done';

    // REQ-BRN-021: local changes in the way are a question, not an error.
    if (overwrittenPaths(result.stderr).length > 0) {
      return this.resolveLocalChanges(repository, request, result.stderr, page);
    }
    void safeWindow.showErrorMessage(vscode.l10n.t('Could not check out {0}: {1}.', request.ref, gitReason(result)));
    return undefined;
  }

  /**
   * The ignored files that the checkout's target tracks, which it would overwrite: `ls-files -o -i
   * --exclude-standard` against `ls-tree -r --name-only <target>`.
   */
  private async ignoredTrackedBy(repository: Repository, request: Parameters<typeof checkoutArgs>[0]): Promise<string[]> {
    const target = request.createTracking?.remote ?? request.ref;
    const ignored = await this.repositories.git.textOrNull(['ls-files', '-z', '-o', '-i', '--exclude-standard'], { cwd: repository.root });
    if (!ignored) return [];
    const tracked = await this.repositories.git.textOrNull(['ls-tree', '-r', '-z', '--name-only', '--end-of-options', target], { cwd: repository.root });
    if (!tracked) return [];
    const there = new Set(tracked.split('\0').filter(Boolean));
    return ignored.split('\0').filter((path) => path !== '' && there.has(path));
  }

  /**
   * True, and said, while an operation is open: git checks out a tag or a commit then, and the changes in the way can be
   * the operation's resolution, so none is set aside. Asked again after the dialogs, which can stay open for long. A
   * bisect has no resolution, and checking out another commit is part of it.
   */
  private async refusedWhileOpen(repository: Repository, request: Parameters<typeof checkoutArgs>[0]): Promise<boolean> {
    const open = await openOperation(this.repositories, repository.root);
    if (open === null || open === 'bisect') return false;
    void safeWindow.showErrorMessage(vscode.l10n.t('Could not check out {0}: a {1} is in progress, and local changes are in the way. Finish or abort it first. Nothing was set aside.', request.ref, open));
    return true;
  }

  /**
   * REQ-BRN-021 and REQ-BRN-022: the three-way question, and a recoverable stash.
   *
   * The prompt comes from `core/sync/pull.ts`, which is where REQ-SYN-011 pointed when it
   * said "the same three-way choice as Smart Checkout". One implementation, two callers.
   */
  private async resolveLocalChanges(
    repository: Repository,
    request: Parameters<typeof checkoutArgs>[0],
    stderr: string,
    view: Asking | undefined,
  ): Promise<Outcome> {
    if (await this.refusedWhileOpen(repository, request)) return undefined;
    const files = overwrittenPaths(stderr);
    const against = request.createTracking?.remote ?? request.ref;
    // Before all that the question says is read.
    const same = await this.changesAsked(repository, against, files, () => this.ignoredTrackedBy(repository, request));
    // The first command makes the comparison, in its own job.
    const first = guard(same);
    // The dialog shows what Smart runs, exactly, before anything runs.
    const named = stashMessage(repository.identity.label);
    const putBack = putBackStep(repository.root, 'checkout');
    // Ignored files the target tracks go to a stash of their own first (Smart's
    // `--include-untracked` leaves them out, and the switch would overwrite them), and stay there.
    const ignoredInTheWay = await this.ignoredTrackedBy(repository, request);
    const ignoredArgs = ignoredStashArgs(`gongjubao: switch ${request.ref} backup (ignored files)`, ignoredInTheWay);
    const prompt = localChangePrompt('Checkout', files, [
      ...(ignoredInTheWay.length > 0 ? [displayCommandLine('git', ignoredArgs)] : []),
      displayCommandLine('git', stashAllArgs(named)),
      displayCommandLine('git', checkoutArgs(request)),
      `${displayCommandLine('git', putBack.argv.slice(0, -1))} <that stash>`,
    ]);
    const page = this.page;
    let paged: Outcome;
    const choice = await askLocalChanges('Checkout', prompt, files, this.repositories.git, repository.root, against,
      page ? async () => { paged = await this.choosePerFile(page, repository, request, files, against); } : undefined, view);
    if (choice === 'page') return paged;
    if (choice === 'cancel') return undefined;

    if (choice === 'force') {
      // REQ-BRN-021: force needs a second confirmation naming the loss.
      const confirmed = await askEither(view, {
        repository: { git: this.repositories.git, root: repository.root },
        ...titled(vscode.l10n.t('Discard your local changes and check out?'), localise(message('Everything not committed, the'
          + ' {0} {0,choice,1#file|2#files} in the way and every other change, and any ignored file the'
          + ' checkout would overwrite, goes to a stash first, so `git stash apply` can bring it back.', files.length))),
        buttons: ['Discard and Check Out'],
      });
      if (confirmed !== 'Discard and Check Out') return undefined;
      // `checkout --force` discards every local change,
      // staged, unstaged and untracked, not only the files git named, and keeps nothing. A backup
      // stash of everything, then an ordinary checkout.
      // An ignored file the target tracks is overwritten by the checkout, and
      // `--include-untracked` leaves ignored files out: those go to a
      // second stash of their own, `--all` with exactly their paths.
      const backupMessage = `gongjubao: force checkout ${request.ref} backup`;
      const forceIgnoredArgs = ignoredStashArgs(`gongjubao: force checkout ${request.ref} backup (ignored files)`, ignoredInTheWay);
      // Review mode: every stash and the checkout on one page, the confirmation first.
      const approved = await this.approve(repository, request, [
        { title: message('Set your changes aside'), executable: 'git', argv: stashAllArgs(backupMessage), cwd: repository.root, network: false },
        ...(ignoredInTheWay.length > 0 ? [{ title: message('Set aside the ignored files the checkout would overwrite'), executable: 'git' as const, argv: forceIgnoredArgs, cwd: repository.root, network: false }] : []),
        this.checkoutStep(repository, request, true),
      ], 'force');
      if (approved === 'cancel') return undefined;
      if (await this.refusedWhileOpen(repository, request)) return 'stopped';
      const backup = await stashAll(this.repositories.git, repository, backupMessage, { ticket: approved, step: 0 }, undefined, first);
      if (first.signal.aborted) return 'changed';
      if (backup.pushed.exitCode !== 0 || (backup.ref === null && ignoredInTheWay.length === 0)) {
        const reason = gitReason(backup.pushed).replace(/^git exited \d+$/, 'nothing was stashed');
        // Old git can fail after it has made the entry.
        const left = backup.pushed.exitCode !== 0 ? backup.ref : null;
        void stashPushFailed(repository, left
          ? vscode.l10n.t('Could not set your changes aside: {0}. The stash {1} was made all the same and may hold your changes staged; check the stash and the staged files before you check out again. Nothing was checked out.', reason, left.slice(0, 12))
          : vscode.l10n.t('Could not set your changes aside: {0}. Nothing was checked out.', reason), left);
        await this.repositories.rescan();
        return undefined;
      }
      let ignoredBackup: string | null = null;
      if (ignoredInTheWay.length > 0) {
        const aside = await stashAll(this.repositories.git, repository, undefined, { ticket: approved, step: 1 }, forceIgnoredArgs);
        if (aside.pushed.exitCode !== 0 || aside.ref === null) {
          void safeWindow.showErrorMessage(vscode.l10n.t('Could not set aside the ignored files the checkout would overwrite ({0}), so nothing was checked out. Your other changes are in the stash {1}.', ignoredInTheWay.join(', '), backup.ref ?? 'none'));
          await this.repositories.rescan();
          return undefined;
        }
        ignoredBackup = aside.ref;
      }
      const kept = [backup.ref, ignoredBackup].filter((each): each is string => each !== null);
      const forced = await this.switching(checkoutArgs(request), {
        cwd: repository.root, intent: 'mutate', review: { ticket: approved, step: ignoredInTheWay.length > 0 ? 2 : 1 },
      });
      await this.repositories.rescan();
      if (forced.exitCode !== 0) {
        void safeWindow.showErrorMessage(vscode.l10n.t('Could not check out {0}: {1}. Your changes are in the stash {2}.', request.ref, gitReason(forced), kept.join(' and ')));
        return undefined;
      }
      void safeWindow.showInformationMessage(vscode.l10n.t('Checked out {0}. Your local changes are in the stash {1}; `git stash apply <stash>` brings them back.', request.ref, kept.join(' and ')));
      return 'done';
    }

    // Smart: stash, check out, restore. Named and popped by name, for the reason
    // `stashAll` records (REQ-SYN-022, REQ-BRN-022).
    // Review mode: setting aside and checking out on one page, and putting back shown as step 3
    // without a ticket (a stash pop, which no review level holds; its entry known only once step 1 made it).
    const ignoring = ignoredInTheWay.length > 0 ? 1 : 0;
    const approved = await this.approve(repository, request, [
      ...(ignoring ? [{ title: message('Set aside the ignored files the checkout would overwrite'), executable: 'git' as const, argv: ignoredArgs, cwd: repository.root, network: false }] : []),
      { title: message('Set your changes aside'), executable: 'git', argv: stashAllArgs(named), cwd: repository.root, network: false },
      this.checkoutStep(repository, request, true),
      putBack,
    ], 'smart');
    if (approved === 'cancel') return undefined;
    if (await this.refusedWhileOpen(repository, request)) return 'stopped';
    let ignoredBackup: string | null = null;
    if (ignoring) {
      const aside = await stashAll(this.repositories.git, repository, undefined, { ticket: approved, step: 0 }, ignoredArgs, first);
      if (first.signal.aborted) return 'changed';
      if (aside.pushed.exitCode !== 0 || aside.ref === null) {
        void safeWindow.showErrorMessage(vscode.l10n.t('Could not set aside the ignored files the checkout would overwrite ({0}), so nothing was checked out.', ignoredInTheWay.join(', ')));
        await this.repositories.rescan();
        return undefined;
      }
      ignoredBackup = aside.ref;
    }
    const { pushed, ref } = await stashAll(this.repositories.git, repository, named, { ticket: approved, step: ignoring }, undefined, ignoring ? undefined : first);
    if (first.signal.aborted) return 'changed';
    if (pushed.exitCode !== 0) {
      // Old git can fail after it has made the entry.
      void stashPushFailed(repository, ref
        ? vscode.l10n.t('Could not stash your changes: {0}. The stash {1} was made all the same and may hold your changes staged; check the stash and the staged files before you check out again. Nothing was checked out.', gitReason(pushed), ref.slice(0, 12))
        : vscode.l10n.t('Could not stash your changes: {0}. Nothing was checked out.', gitReason(pushed)), ref);
      return undefined;
    }

    const checkedOut = await this.switching(checkoutArgs(request), {
      cwd: repository.root,
      intent: 'mutate',
      review: { ticket: approved, step: 1 + ignoring },
    });
    if (checkedOut.exitCode !== 0) {
      const kept = [ref, ignoredBackup].filter((each): each is string => each !== null);
      void safeWindow.showErrorMessage(
        kept.length === 0
          ? vscode.l10n.t('Could not check out {0}: {1}. Your changes are in the stash.', request.ref, gitReason(checkedOut))
          : kept.length === 1
            ? vscode.l10n.t('Could not check out {0}: {1}. Your changes are in {2}.', request.ref, gitReason(checkedOut), kept[0]!)
            : vscode.l10n.t('Could not check out {0}: {1}. Your changes are in {2} and {3}.', request.ref, gitReason(checkedOut), kept[0]!, kept[1]!),
      );
      return undefined;
    }
    await this.restore(repository, request, ref);
    if (ignoredBackup) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Checked out {0}. The ignored files it would have overwritten ({1}) are in the stash {2}; `git stash apply {2}` brings them back.',
        request.ref, ignoredInTheWay.join(', '), ignoredBackup));
    }
    return 'done';
  }

  /** What a question about local changes in the way is about: these files and those of `others`, the index, HEAD, the operation and the commit of `against`. */
  private async changesAsked(repository: Repository, against: string, files: readonly string[], others: () => Promise<readonly string[]> = async () => []): Promise<Same> {
    const { git } = this.repositories;
    const read = async () => {
      const disk = [diskNow(repository.root, files)];
      const found = await others();
      disk.push(JSON.stringify(found), diskNow(repository.root, found));
      const [now, target] = await Promise.all([repositoryNow(git, repository.root), revisionNow(git, repository.root, against)]);
      return now === undefined || Object.values(target)[0] === '' ? undefined : { ...now, ...target, disk: JSON.stringify(disk) };
    };
    const before = await read();
    return async (seen) => unchanged(before, await read(), seen);
  }

  /** Smart's last step, the page's too: the stash popped by its identity, and what to say (REQ-BRN-022). */
  private async restore(repository: Repository, request: Parameters<typeof checkoutArgs>[0], ref: string | null): Promise<void> {
    const popped = await popStash(this.repositories.git, repository, ref);
    await this.repositories.rescan();

    if (popped.kept && ref) {
      // A pop that kept the entry: back, but not all of it; the entry is kept and the user told what is missing.
      void offerKeptStash(this.repositories.git, repository, ref, popped.kept);
      return;
    }
    if (popped.exitCode !== 0) {
      // REQ-BRN-022: still recoverable, and the user is told exactly where. REQ-CNF-030's
      // sentence first, and the same source noted for Resolve Conflicts.
      const source = { kind: 'restore', operation: 'checkout', from: request.ref } as const;
      noteConflictSource(this.repositories, repository.root, source);
      void safeWindow.showWarningMessage(localise(message(
        '{0}. Checked out; your changes are still in {1}; run `git stash apply {1}` once the conflict is resolved.',
        localise(sourceFraming(source)), ref ?? 'stash@{0}',
      )));
      return;
    }
    this.output.info(`Smart checkout finished; changes restored from ${ref ?? 'the stash'}.`);
  }

  /**
   * REQ-BRN-025: the page, one choice per changed file; then Apply runs what it showed. Every changed
   * file but an ignored one is listed, the ones git named (`inTheWay`) first.
   */
  private async choosePerFile(
    page: SwitchPage, repository: Repository, request: Parameters<typeof checkoutArgs>[0], inTheWay: readonly string[], against: string,
  ): Promise<Outcome> {
    const entries = repository.state.status.entries.filter((entry) => entry.unstaged !== 'ignored');
    const files = switchFiles(entries.map((entry) => ({ path: entry.path, status: statusLetter(entry) })), inTheWay);
    const messages = {
      backup: `gongjubao: force switch ${request.ref} backup`,
      smart: stashMessage(repository.identity.label),
      ignored: `gongjubao: switch ${request.ref} backup (ignored files)`,
    };
    // `git switch` overwrites an ignored file the target tracks without a word: set aside whatever the choices.
    const ignored = await this.ignoredTrackedBy(repository, request);
    const plan = (choices: readonly SwitchChoice[]) => switchPlan({ switchArgs: checkoutArgs(request), files, choices, messages, ignored });
    // A row's file: a changed one, or past them an ignored one the target tracks (`pageGroups`).
    const rowFile = (index: number): ChangedFile => files[index] ?? { path: ignored[index - files.length] as string, status: '!', inTheWay: true };
    /** Set by a yes to the question over the page. Without one there is nothing to compare. */
    let same = async () => true;
    const answer = await page.open({
      title: vscode.l10n.t('Switch to {0}', visibleOnOneLine(request.ref)),
      files,
      ignored,
      choices: files.map(defaultChoice),
      view: (choices) => switchPageView(repository, request.ref, files, ignored, choices, plan(choices)),
      diff: (index) => this.fileDiff(repository, rowFile(index), index, against),
      openInEditor: async (index) => { await localChangeDiffs.open?.(repository.root, rowFile(index).path, against); },
      confirm: async (choices, asking) => {
        const forced = files.filter((_, index) => choices[index] === 'force').map((file) => file.path);
        const asked = await this.changesAsked(repository, against, forced);
        if (!(await confirmForce(forced, request.ref, messages.backup, { git: this.repositories.git, root: repository.root }, asking))) return false;
        if (await asked()) {
          same = asked;
          return true;
        }
        changedMeanwhile(vscode.l10n.t('Checkout'));
        return false;
      },
      copy: async (choices) => {
        await copyCommands(...pastedCommands(plan(choices)));
      },
    });
    if (answer === 'cancel') return undefined;
    return this.applyChoices(repository, request, answer.choices, plan(answer.choices), messages, guard(same));
  }

  /** Runs the page's plan on one review ticket: the backup stash, the Smart stash, the switch, the restore. */
  private async applyChoices(
    repository: Repository, request: Parameters<typeof checkoutArgs>[0], choices: readonly SwitchChoice[],
    plan: readonly SwitchStep[], messages: { backup: string; smart: string; ignored: string },
    /** For the first command, which makes the comparison in its own job. */
    first: ReturnType<typeof guard>,
  ): Promise<Outcome> {
    const shown = shownCommands(plan);
    const steps: PlanStep[] = plan.map((step, index): PlanStep => {
      const title = stepComment(step, choices, request.ref);
      if (step.role !== 'restore') return { title, executable: 'git', argv: [...step.argv], cwd: repository.root, network: false };
      const put = putBackStep(repository.root, 'checkout');
      return { ...put, title, argv: (shown[index] as { words: readonly string[] }).words.slice(1) };
    });
    const setAside = choices.includes('smart') ? 'smart' : choices.includes('force') ? 'force' : undefined;
    const approved = await this.approve(repository, request, steps, setAside);
    if (approved === 'cancel') return undefined;
    if (await this.refusedWhileOpen(repository, request)) return 'stopped';
    const git = this.repositories.git;
    /** The backups made so far (the ignored files', Force's); Smart's is restored, so it is apart. */
    const backups: string[] = [];
    let smart: string | null = null;
    for (const [index, step] of plan.entries()) {
      const review = { ticket: approved, step: index };
      if (step.role === 'ignored' || step.role === 'backup' || step.role === 'smart') {
        const pushed = await stashAll(git, repository, messages[step.role === 'ignored' ? 'ignored' : step.role === 'backup' ? 'backup' : 'smart'], review, [...step.argv], index === 0 ? first : undefined);
        if (first.signal.aborted) return 'changed';
        if (pushed.pushed.exitCode !== 0 || pushed.ref === null) {
          const reason = gitReason(pushed.pushed).replace(/^git exited \d+$/, 'nothing was stashed');
          const left = pushed.pushed.exitCode !== 0 ? pushed.ref : null;
          void stashPushFailed(repository, backups.length > 0
            ? vscode.l10n.t('Could not set your changes aside: {0}. Nothing was checked out; what was set aside before is in {1}.', reason, backups.map((each) => each.slice(0, 12)).join(' and '))
            : vscode.l10n.t('Could not set your changes aside: {0}. Nothing was checked out.', reason), left);
          await this.repositories.rescan();
          return undefined;
        }
        if (step.role === 'smart') smart = pushed.ref;
        else backups.push(pushed.ref);
      } else if (step.role === 'switch') {
        const switched = await this.switching([...step.argv], { cwd: repository.root, intent: 'mutate', review, ...(index === 0 ? first : {}) });
        if (first.signal.aborted) return 'changed';
        if (switched.exitCode !== 0) {
          await this.repositories.rescan();
          const kept = [...backups, smart].filter((each): each is string => each !== null);
          void safeWindow.showErrorMessage(kept.length > 0
            ? vscode.l10n.t('Could not check out {0}: {1}. Your changes are in {2}.', request.ref, gitReason(switched), kept.join(' and '))
            : vscode.l10n.t('Could not check out {0}: {1}.', request.ref, gitReason(switched)));
          return undefined;
        }
      }
    }
    if (smart !== null) await this.restore(repository, request, smart);
    else await this.repositories.rescan();
    if (backups.length > 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Checked out {0}. Your local changes are in the stash {1}; `git stash apply <stash>` brings them back.', request.ref, backups.join(' and ')));
    }
    return 'done';
  }

  /** A file's diff for the page: the target's version against the working tree's. */
  private async fileDiff(repository: Repository, file: ChangedFile, index: number, against: string): Promise<SwitchDiffView> {
    const [theirs, yours] = await Promise.all([
      this.repositories.git.textOrNull(['show', '--end-of-options', `${against}:${file.path}`], { cwd: repository.root }),
      diskText(repository.root, file.path),
    ]);
    if ((theirs ?? '').includes('\0') || yours.includes('\0')) return { index, path: file.path, hunks: [], note: vscode.l10n.t('A binary file: no text to compare.') };
    const lines = (text: string | null) => (text === null || text === '' ? [] : text.replace(/\n$/, '').split('\n'));
    const hunks = diffHunks(lines(theirs), lines(yours));
    return { index, path: file.path, hunks, ...(theirs === null ? { note: vscode.l10n.t('{0} has no such file.', against) } : {}) };
  }

}

/** The row's status letter, as VS Code's Source Control shows it. */
function statusLetter(entry: FileEntry): string {
  if (entry.unstaged === 'untracked') return 'U';
  if (entry.unstaged === 'deleted' || entry.staged === 'deleted') return 'D';
  if (entry.staged === 'added') return 'A';
  if (entry.staged === 'renamed') return 'R';
  return 'M';
}

/** REQ-BRN-021's second confirmation, for the page: the Force files and the stash their changes go to. */
async function confirmForce(forced: readonly string[], target: string, backup: string, repository: EitherQuestion['repository'], page: Asking): Promise<boolean> {
  const discardButton = vscode.l10n.t('Discard and Switch');
  const picked = await askEither(page, {
    repository,
    message: localise(message('Discard your local changes to {0} {0,choice,1#file|2#files} and switch?', forced.length)),
    list: forced,
    detail: vscode.l10n.t('They are replaced by {0}\'s version. Your changes go to the stash \'{1}\' first, and only there: `git stash apply` brings them back.', target, backup),
    buttons: [discardButton],
  });
  return picked === discardButton;
}

/** The page's text for `choices`, localised here: the page holds no English (DESIGN.md E7). */
function switchPageView(
  repository: Repository, ref: string, files: readonly ChangedFile[], ignored: readonly string[], choices: readonly SwitchChoice[], plan: readonly SwitchStep[],
): Omit<import('../core/branches/switch-page').SwitchPageView, 'choices'> {
  const target = visibleOnOneLine(ref);
  const count = (choice: SwitchChoice) => choices.filter((each) => each === choice).length;
  const blocking = files.filter((file) => file.inTheWay).length;
  const row = (file: string, status: string, inTheWay: boolean) => {
    const path = visibleOnOneLine(file);
    const slash = path.lastIndexOf('/');
    return { name: path.slice(slash + 1), folder: slash < 0 ? '' : path.slice(0, slash), status, inTheWay };
  };
  const tally = vscode.l10n.t('{0} files: {1} Smart · {2} Keep local · {3} Force', files.length, count('smart'), count('keep'), count('force'));
  return {
    title: vscode.l10n.t('Switch to {0}: your local changes are in the way', target),
    // The ignored files the target tracks named too, only when there are any.
    lead: ignored.length === 0
      ? vscode.l10n.t('{0} changes {1} of the {2} files you have changed. Choose for each file what happens to your copy, then Apply.', target, blocking, files.length)
      : localise(message('{0} changes {1} of the {2} files you have changed, and {3} ignored {3,choice,1#file|2#files} it tracks. Choose for each file what happens to your copy, then Apply.',
        target, blocking, files.length, ignored.length)),
    facts: [[vscode.l10n.t('Repository'), repository.identity.label], [vscode.l10n.t('From'), visibleOnOneLine(repository.state.branch ?? 'HEAD')], [vscode.l10n.t('To'), target]],
    files: files.map((file) => row(file.path, file.status, file.inTheWay)),
    // No status letter: the row's mark and text say what it is.
    ignored: ignored.map((path) => row(path, '', true)),
    commands: shownCommands(plan).map((each, index) => ({ ...each, comment: `${index + 1}. ${localise(stepComment(plan[index] as SwitchStep, choices, target))}` })),
    // The ignored files apart: they take no choice.
    tally: ignored.length === 0 ? tally : vscode.l10n.t('{0} · {1} ignored, set aside', tally, ignored.length),
    labels: {
      toolbar: vscode.l10n.t('Switch to {0}', target),
      cancel: vscode.l10n.t('Cancel'), cancelTitle: vscode.l10n.t('Cancel (Escape)'),
      apply: vscode.l10n.t('Apply'), applyTitle: process.platform === 'darwin' ? vscode.l10n.t('Apply (⌘+Enter)') : vscode.l10n.t('Apply (Ctrl+Enter)'),
      inTheWay: vscode.l10n.t('In the way ({0})', blocking + ignored.length), inTheWayNote: vscode.l10n.t('{0} changes these', target),
      notInTheWay: vscode.l10n.t('Not in the way ({0})', files.length - blocking), all: vscode.l10n.t('all:'),
      smart: vscode.l10n.t('Smart'), smartTitle: vscode.l10n.t('Stash it, switch, and restore it on {0}', target),
      keep: vscode.l10n.t('Keep local'), keepTitle: vscode.l10n.t('Leave it as it is; the switch carries it'),
      keepOff: vscode.l10n.t('Not possible: {0} changes this file too, so git will not switch over it', target),
      force: vscode.l10n.t('Force'), forceTitle: vscode.l10n.t('Take {0}\'s version; your changes go to a backup stash', target),
      choiceFor: vscode.l10n.t('What happens to {0}'),
      commandsHeading: vscode.l10n.t('What Apply runs'), commandsNote: vscode.l10n.t('changes as you choose; nothing runs before Apply'),
      copy: vscode.l10n.t('Copy'), pickFile: vscode.l10n.t('Select a file to see {0}\'s version beside your copy.', target),
      openInEditor: vscode.l10n.t('Open in Editor'), targetSide: target, yourSide: vscode.l10n.t('Your copy'),
      inlineSides: vscode.l10n.t('{0} – Your copy, inline (too narrow for two sides)', target),
      forceNote: vscode.l10n.t('Force replaces your copy with {0}\'s. Your changes to it (the lines marked +) leave the working tree; they are kept only in the backup stash, and `git stash apply` brings them back.', target),
      noFile: vscode.l10n.t('No such file'), binary: vscode.l10n.t('A binary file'), working: vscode.l10n.t('Working…'),
      ignored: vscode.l10n.t('ignored'),
      ignoredAside: vscode.l10n.t('Set aside in the ignored-files stash (step 1), then replaced by {0}’s version', target),
      ignoredShort: vscode.l10n.t('Set aside (step 1), then replaced'),
      ignoredNote: vscode.l10n.t('An ignored file {0} tracks: the switch would overwrite it, so step 1 keeps your copy in the ignored-files stash first, whatever you choose for the other files; `git stash apply` brings it back.', target),
    },
  };
}
