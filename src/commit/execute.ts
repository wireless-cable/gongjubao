import * as vscode from 'vscode';
import { readOnlyRefusal } from '../core/git/invocation';
import {
  blockingGuards, repositoryStateGuard, crlfGuard, COMMIT_ANYWAY, largeFileGuard, filenameGuard, CRLF_FIX, crlfToLf,
  oversizedFiles, problematicFilenames,
  type CommitContext, type GuardResult, type SizedPath,
} from '../core/commit/guards';
import { CLEANUP_ARGS } from '../core/commit/message';
import { commitHookGate } from '../review/commit-hooks';
import { commitArgsFor, amendWarning, isProtected } from '../core/commit/amend';
import { shouldReviewPush, upstreamPushArgs, PUSH_TARGET_FORMAT, type PushDialog } from '../core/sync/push';
import { pushDialog } from '../core/renamed-settings';
import {
  planRollback, confirmationMessage, affectedPaths, deleteButton, nothingToRollBack, NOTHING_TO_ROLL_BACK, POINTER_NOTE, rollbackChanges, rollbackSteps, type RollbackTarget,
} from '../core/commit/rollback';
import {
  affectedRepositories, describeIntent, commitLabel, summarise, amendRefusal, rollbackFailed,
  type RepositoryWork, type RepositoryResult, type AmendCheck,
} from '../core/commit/multi';
import { ACTIONS } from '../core/notify/notification';
import { present } from '../notify/present';
import { abortOn, publishedCheck, runPush } from '../git/operations';
import { read, readMigrated, protectedBranchPatterns, folderScope } from '../settings';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { CommitMessageEditor } from './message-editor';
import type { GitConsole } from '../console/git-console';
import { localise } from '../l10n';
import { modifyWaits } from '../core/rewrite/modify';
// Aliased: `message` is the commit message throughout this file, and the shadowing was
// a type error rather than a silent one only because the local is a string.
import { message as phrase } from '../core/l10n/message';
import { nulPaths, lastLine, progressLines, withoutPeriod } from '../core/git/delimited';
import { gitProgress, safeWindow, type GitProgress } from '../notify/messages';
import type { Asking } from '../core/question';
import { askEither, changedMeanwhile, type EitherQuestion } from '../notify/question';
import { repositoryNow, unchanged, type Now } from './files-now';
import { createNonce } from '../core/log/csp';
import { describeRollback, optionWords, rollbackStepTitle, describeCommit } from '../core/review/describe';
import { touchesOf, stdinOf, type PlanStep } from '../core/review/plan';
import { planHooks, remoteUrl } from '../review/hooks';
import { crlfOffenders } from './crlf';
import { conversionOf } from '../git/conversion';
import { mapWithConcurrency } from '../core/workspace/pool';
import { hiddenChangesOf } from './hidden';
import { hiddenStaged, notCommitted } from '../core/changes/hidden';

/**
 * Running a commit (REQ-CMT-050…058) and rolling changes back (REQ-CMT-060, 061).
 */
export class CommitRunner {
  /**
   * Set once the push surface exists (REQ-SYN-037).
   *
   * Injected rather than constructed here: the commit runner is built before the push
   * surface, and the push surface needs the updater, which needs the diff provider. A
   * setter keeps that order from becoming a chain of constructor arguments nobody can
   * reorder — and Commit-and-Push falls back to a plain push if it was never set.
   */
  private reviewPush: (repository: Repository) => Promise<void> = async () => undefined;

  constructor(
    private readonly repositories: RepositoryManager,
    private readonly message: CommitMessageEditor,
    private readonly console: GitConsole,
  ) {}

  /** REQ-SYN-037: the review Commit-and-Push defers to when the settings ask for one. */
  useReviewedPush(review: (repository: Repository) => Promise<void>): void {
    this.reviewPush = review;
  }

  /** What each repository would commit (REQ-CMT-070). */
  private work(): Array<RepositoryWork & { repository: Repository }> {
    return this.repositories.all.map((repository) => ({
      repository,
      root: repository.workspacePath,
      label: repository.identity.label,
      paths: repository.state.status.entries
        .filter((entry) => entry.staged !== 'unmodified' && entry.staged !== 'untracked')
        .map((entry) => entry.path),
    }));
  }

  /**
   * Ask a confirm-guard, honouring its suppression setting, and say which choice was taken:
   * `null` for cancel, `''` when nothing needed asking, otherwise the guard's own (English)
   * choice, so a caller can act on a choice beyond "go on" (REQ-CMT-054's Fix and Commit).
   *
   * REQ-CMT-061's rollback is deliberately not routed through here: it has no
   * suppression, and giving it one would be a one-line change if it were.
   */
  private async ask(guard: GuardResult | null, busy: Busy, scope: vscode.Uri): Promise<string | null> {
    if (!guard) return '';
    // The repository's folder, so a folder's `warnAbout*` value applies.
    if (guard.suppressedBy && !read<boolean>(guard.suppressedBy, scope)) return '';

    // `choices[0]` is the cancel choice (see `GuardResult.choices`): the modal draws its own
    // Cancel, so only the rest are shown, and a dismissed dialog answers `undefined`.
    // Both halves are localised, and the comparison uses the *localised* label rather than
    // the English one: `showWarningMessage` returns the string it displayed, so comparing
    // against `'Cancel'` would treat every non-English cancellation as a confirmation.
    // Cancelling a commit guard by accepting it is a data-loss shape, not an inconvenience.
    const choices = guard.choices ?? ['Cancel', 'Continue'];
    const labels = choices.map((choice) => vscode.l10n.t(choice));
    const picked = await this.question(busy, {
      message: localise(guard.message), page: { title: localise(COMMIT_ANYWAY), text: localise(guard.text ?? guard.message) }, buttons: labels.slice(1),
    });
    const index = picked === undefined ? -1 : labels.indexOf(picked);
    if (index <= 0) return null;
    return choices[index] as string;
  }

  /**
   * One of Commit's questions: over the page where Commit was started, else in the popup. The page leaves the message box and
   * the other views usable, so an answer counts only while all that Commit was asked about is as it was at its first question.
   */
  private async question(busy: Busy, asked: Omit<EitherQuestion, 'repository'>): Promise<string | undefined> {
    const over = busy.page?.canAsk === true;
    if (over) busy.asked ??= await this.about(busy.repositories);
    const picked = await busy.pause(() => askEither(busy.page, { ...asked, repository: null }));
    if (picked === undefined) return undefined;
    if (over && !unchanged(busy.asked, await this.about(busy.repositories))) {
      changedMeanwhile(vscode.l10n.t('Commit'));
      return undefined;
    }
    busy.resume();
    return picked;
  }

  /** The message and the repositories of a commit; for an amend, also whether its commit is pushed. */
  private async about(repositories: readonly Repository[]): Promise<Now | undefined> {
    const { git } = this.repositories;
    const amend = this.message.amendState.enabled;
    const states = await Promise.all(repositories.map(async (each) => [await repositoryNow(git, each.root), amend ? (await publishedCheck(git, each)).pushed : null] as const));
    return states.some(([state]) => state === undefined) ? undefined : { commit: JSON.stringify([this.message.committableMessage, amend, states]) };
  }

  private async confirm(guard: GuardResult | null, busy: Busy, scope: vscode.Uri): Promise<boolean> {
    return (await this.ask(guard, busy, scope)) !== null;
  }

  /**
   * REQ-CMT-054's Fix and Commit: replace each file's **staged** content with its LF form.
   *
   * Only the index changes. `git add --renormalize` would re-read the working tree and stage
   * edits the user had deliberately left unstaged, so the blob is rewritten directly.
   */
  private async fixCrlf(repository: Repository, paths: readonly string[]): Promise<boolean> {
    const restaged: string[] = [];
    // Cancel on a review page stops here, as a cancel: nothing is committed, and what was already
    // restaged with LF is said, since the index keeps it.
    const cancelled = (): false => {
      if (restaged.length > 0) {
        void safeWindow.showInformationMessage(vscode.l10n.t('Fix and Commit was cancelled, and nothing was committed; already restaged with LF: {0}.', restaged.join(', ')));
      }
      return false;
    };
    for (const path of paths) {
      // A file git calls binary is left as it is
      // (`diff --numstat` gives `-` for it), and the blob is read and written as bytes: it was
      // decoded as UTF-8, which replaced a non-UTF-8 byte with U+FFFD and corrupted the file.
      const numstat = await this.repositories.git.text(['diff', '--cached', '--numstat', '-z', '--', path], { cwd: repository.root });
      if (numstat.startsWith('-\t-\t')) continue;
      // What a filter made (an encrypted text, a pointer) is the filter's own form: other line ends can break it.
      if ((await conversionOf(this.repositories.git, repository.root, path))?.filter !== false) continue;
      const entry = await this.repositories.git.text(['ls-files', '-s', '--', path], { cwd: repository.root });
      const mode = entry.split(' ')[0];
      if (!mode) continue;
      const chunks: Buffer[] = [];
      const shown = await this.repositories.git.run(['cat-file', 'blob', `:0:${path}`], {
        cwd: repository.root,
        onStdoutBytes: (chunk) => chunks.push(chunk),
      });
      if (shown.exitCode !== 0) continue;
      let blob = '';
      // Stops at the first failure, said: committing after a failed rewrite commits what the guard
      // was about, or a half-rewritten index.
      const hashed = await this.repositories.git.run(['hash-object', '-w', '--no-filters', '--stdin'], {
        cwd: repository.root, stdin: crlfToLf(Buffer.concat(chunks)), intent: 'mutate', onStdout: (chunk) => (blob += chunk),
      });
      blob = blob.trim();
      if (hashed.cancelled) return cancelled();
      if (hashed.exitCode !== 0 || !/^[0-9a-f]{40,64}$/.test(blob)) {
        void safeWindow.showErrorMessage(vscode.l10n.t('Fix and Commit stopped, and nothing was committed: {0} could not be rewritten ({1}).', path, lastLine(hashed.stderr)));
        return false;
      }
      const updated = await this.repositories.git.run(['update-index', '--cacheinfo', `${mode},${blob},${path}`], { cwd: repository.root, intent: 'mutate' });
      if (updated.cancelled) return cancelled();
      if (updated.exitCode !== 0) {
        void safeWindow.showErrorMessage(vscode.l10n.t('Fix and Commit stopped, and nothing was committed: {0} could not be restaged ({1}).', path, lastLine(updated.stderr)));
        return false;
      }
      restaged.push(path);
    }
    return true;
  }

  /** Sizes of the staged paths, for REQ-CMT-055. */
  private async sizesOf(repository: Repository, paths: readonly string[]): Promise<SizedPath[]> {
    // 32 at a time, not one after another, for a commit of thousands of files.
    const sizes = (await mapWithConcurrency(paths, async (path): Promise<SizedPath | null> => {
      try {
        const stat = await vscode.workspace.fs.stat(vscode.Uri.file(`${repository.root}/${path}`));
        return { path, bytes: stat.size };
      } catch {
        // Gone from disk: it cannot be oversized, and its absence is not this guard's
        // business.
        return null;
      }
    }, 32)).fulfilled;
    return sizes.filter((size): size is SizedPath => size !== null);
  }

  /** Everything git already tracks, for the case-collision check (REQ-CMT-056). */
  private async trackedPaths(repository: Repository): Promise<string[]> {
    const out = await this.repositories.git.text(['ls-files', '-z'], { cwd: repository.root });
    return nulPaths(out);
  }

  /**
   * Commit (REQ-CMT-050, REQ-CMT-070…075).
   *
   * One action, one message, one commit per affected repository. Nothing is atomic across
   * them and the UI says so first; a failure in one does not stop or undo the others.
   */
  /** The commit a Modify waits to amend, abbreviated, while one does; set by `activate`. */
  modifyWaiting: (() => string | null) | undefined;

  async commit(options: { push: boolean; allowEmpty?: boolean; noVerify?: boolean; page?: Asking | undefined }): Promise<boolean> {
    // While a Modify waits, `commit --amend` here would fold the parent into the Modify's commit.
    const waiting = this.modifyWaiting?.() ?? null;
    if (waiting !== null) {
      void safeWindow.showWarningMessage(localise(modifyWaits(waiting)));
      return false;
    }
    // On a large repository the checks below took minutes with nothing on screen, and
    // Commit looked as if it did nothing. The progress is up from the first moment and down on every
    // way out, and an error nothing else reported is said here rather than lost.
    const busy = new Busy(options.page);
    try {
      return await this.commitAll(options, busy);
    } catch (error) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not commit: {0}.', reasonOfError(error)));
      return false;
    } finally {
      busy.done();
    }
  }

  private async commitAll(
    options: { push: boolean; allowEmpty?: boolean; noVerify?: boolean },
    busy: Busy,
  ): Promise<boolean> {
    const all = this.work();
    // REQ-CMT-082: Commit leaves hidden changes out. One already staged is refused, not committed
    // and not quietly unstaged (a partly staged file would lose its staging).
    const stagedHidden = all.reduce((sum, entry) => sum + hiddenChangesOf(entry.repository)
      .filter((path) => entry.paths.includes(path)).length, 0);
    if (stagedHidden > 0) {
      const show = vscode.l10n.t('Hidden Changes…');
      if (await safeWindow.showErrorMessage(localise(hiddenStaged(stagedHidden)), show) === show) {
        await vscode.commands.executeCommand('gongjubao.hiddenChanges');
      }
      return false;
    }
    busy.say(vscode.l10n.t('Checking {0} staged files…', all.reduce((sum, entry) => sum + entry.paths.length, 0)));
    let affected = affectedRepositories(all) as Array<RepositoryWork & { repository: Repository }>;

    // REQ-CMT-051, REQ-CMT-058: the blocking guards, in their order — trust first, then the
    // message, then whether anything is staged, from `blockingGuards` alone.
    const message = this.message.committableMessage;
    // Kept for Up and Down in the message box, whether or not the commit goes ahead.
    await this.message.remember(message);
    const blocked = blockingGuards({
      includedPaths: affected.flatMap((entry) => entry.paths),
      message,
      // Amend with nothing staged changes the message alone.
      allowEmptyCommit: options.allowEmpty === true || this.message.amendState.enabled,
      detached: false,
      operation: 'none',
      workspaceTrusted: vscode.workspace.isTrusted,
      branch: null,
    });
    if (blocked) {
      void safeWindow.showErrorMessage(localise(blocked.message));
      if (blocked.focus === 'message') await this.message.open();
      if (blocked.focus === 'changes') await vscode.commands.executeCommand('gongjubao.changes.focus');
      return false;
    }

    /**
     * **Commit Empty committed nothing at all**, and the guard above is why it looked right.
     *
     * `affectedRepositories` keeps only entries with `paths.length > 0`, which on a clean tree
     * is none of them. `allowEmpty` let the run past the refusal — and then the loop below
     * iterated an empty list, so no commit was written, no error was shown, and the command
     * reported success. Found by writing the first test that ever invoked it.
     *
     * An empty commit has no paths by definition, so the repository has to come from
     * somewhere other than what is staged: the first in scope, which is the same repository
     * every other single-repository action here acts on. Committing an empty commit to
     * *every* open repository would be a fan-out nobody asked for.
     */
    if (affected.length === 0) {
      const target = all[0];
      if (!target) {
        void safeWindow.showErrorMessage(
          vscode.l10n.t('There is no repository to commit to.'));
        return false;
      }
      affected = [target];
    }
    const readOnly = affected.find(({ repository }) => vscode.workspace.isTrusted && !this.repositories.git.trusts(repository.root));
    if (readOnly) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Nothing was committed. {0}.', readOnlyRefusal(readOnly.repository.root)));
      return false;
    }

    busy.repositories = affected.map(({ repository }) => repository);

    // REQ-CMT-074: amend applies to every affected repository or to none, naming which
    // objected. Amending some and plain-committing to others would produce a set of
    // commits corresponding to nothing the user asked for.
    if (this.message.amendState.enabled) {
      const checks: AmendCheck[] = await Promise.all(
        affected.map(async (entry) => ({
          label: entry.label,
          // Messages, not literals: these are quoted *inside* the refusal sentence, so a
          // plain string here would be one English clause inside a translated sentence.
          objection: amendWarning(await publishedCheck(this.repositories.git, entry.repository)) === null
            ? null
            : isProtected(entry.repository.state.branch, read<string[]>('protectedBranches', folderScope(entry.repository)))
              ? phrase('on a protected branch')
              : phrase('already pushed'),
        })),
      );
      const refusal = amendRefusal(checks);
      if (refusal !== null && affected.length > 1) {
        void safeWindow.showErrorMessage(localise(refusal));
        return false;
      }
    }

    // REQ-CMT-071: say how many, and name them, before anything is written.
    if (affected.length > 1) {
      // The button says it too — "Commit to 3 Repositories", not "Commit" — so nothing on the
      // dialog reads as one operation (`commitLabel`).
      const label = localise(commitLabel(all));
      const intent = localise(describeIntent(all));
      const each = vscode.l10n.t('Each repository gets its own commit with the same message.');
      const proceed = await this.question(busy, {
        message: intent, detail: each, page: { title: vscode.l10n.t('{0}?', label), text: `${intent}\n\n${each}` }, buttons: [label],
        safe: label, sign: 'question',
      });
      if (proceed !== label) return false;
    }

    // REQ-CMT-074: every guard is evaluated against the repository it concerns.
    // Fix and Commit rewrites the index only after every guard of every repository has
    // said yes, so a guard dismissed later leaves the index as it was.
    const fixes: { repository: Repository; paths: string[] }[] = [];
    for (const entry of affected) {
      const crlf = await this.guardsFor(entry.repository, entry.paths, busy);
      if (crlf === null) return false;
      if (crlf.length > 0) fixes.push({ repository: entry.repository, paths: crlf });
    }
    for (const fix of fixes) {
      if (!(await this.fixCrlf(fix.repository, fix.paths))) return false;
    }

    const results: RepositoryResult[] = [];
    for (const [index, entry] of affected.entries()) {
      // REQ-CMT-072: deterministic order, and a failure here does not stop the rest.
      const result = await this.commitOne(entry.repository, entry.paths, message, options, busy,
        affected.length > 1 ? { index: index + 1, of: affected.length } : undefined)
        // Thrown before there was a commit (`commitOne`): this repository has none, and those before it keep theirs.
        // The only repository has no others to report: its error is said as one sentence.
        .catch((error: unknown): RepositoryResult => {
          if (affected.length === 1) throw error;
          return { ...unmade(entry), error: reasonOfError(error) };
        });
      // Review mode: Cancel on a repository's page stops there; the ones before it are committed,
      // and the rest named, as Rollback does.
      if (result.cancelled) {
        const rest = affected.slice(index).map((each) => each.repository.identity.label);
        if (index > 0) void safeWindow.showInformationMessage(vscode.l10n.t('Commit was cancelled; not committed: {0}.', rest.join(', ')));
        // Counted with the others, so that "Committed in 1 of 3" says how many Commit was for.
        if (index > 0) results.push(...affected.slice(index).map((each) => ({ ...unmade(each), cancelled: true })));
        break;
      }
      results.push(result);
    }
    if (results.length === 0) return false;
    const made = results.some((result) => result.error === undefined && !result.cancelled);

    busy.say(vscode.l10n.t('Refreshing…'));
    try {
      await this.repositories.rescan();
      // REQ-CMT-050: a commit that succeeded has consumed its message. Leaving the text in
      // the editor is how a successful commit comes to look like one that did nothing.
      if (made) await this.message.clear();
    } catch (error) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Could not refresh after the commit: {0}.', reasonOfError(error)));
    }
    this.report(results, affected.reduce((sum, entry) => sum + hiddenChangesOf(entry.repository).length, 0));
    return made;
  }

  /**
   * The confirm-guards for one repository, against its own configuration: `null` when one was
   * declined, otherwise the files Fix and Commit was chosen for (the caller fixes them last).
   */
  private async guardsFor(repository: Repository, staged: readonly string[], busy: Busy): Promise<string[] | null> {
    const context: CommitContext = {
      includedPaths: staged,
      message: this.message.committableMessage,
      allowEmptyCommit: true,
      detached: repository.state.detached,
      operation: repository.state.operation,
      workspaceTrusted: true,
      branch: repository.state.branch,
    };

    const scope = folderScope(repository);
    if (!(await this.confirm(repositoryStateGuard(context), busy, scope))) return null;

    const crlf = read<boolean>('warnAboutCrlf', scope) ? await crlfOffenders(this.repositories.git, repository.root, staged) : [];
    const crlfChoice = await this.ask(crlfGuard(crlf), busy, scope);
    if (crlfChoice === null) return null;

    const oversized = oversizedFiles(
      await this.sizesOf(repository, staged),
      read<number | null>('warnAboutLargeFilesMb', scope),
    );
    if (!(await this.confirm(largeFileGuard(oversized), busy, scope))) return null;

    if (read<boolean>('warnAboutBadFileNames', scope)) {
      const problems = problematicFilenames(staged, await this.trackedPaths(repository));
      if (!(await this.confirm(filenameGuard(problems), busy, scope))) return null;
    }
    return crlfChoice === CRLF_FIX ? crlf : [];
  }

  /**
   * REQ-SYN-037: the push Commit and Push runs straight after the commit, or `'dialog'` when the
   * push dialog decides it (`commitAndPush.pushDialog`, or no remote branch to push to, where the
   * dialog asks where).
   */
  private async directPush(repository: Repository): Promise<string[] | 'dialog'> {
    const dialog = shouldReviewPush(
      readMigrated<PushDialog>('commitAndPush.pushDialog', pushDialog),
      isProtected(repository.state.branch, protectedBranchPatterns(folderScope(repository))),
    );
    const branch = repository.state.branch;
    if (dialog || !branch) return 'dialog';
    const upstream = await this.repositories.git.text(
      ['for-each-ref', `--format=${PUSH_TARGET_FORMAT}`, '--end-of-options', `refs/heads/${branch}`],
      { cwd: repository.root });
    return upstreamPushArgs(branch, upstream) ?? 'dialog';
  }

  /** One repository's commit, and its push when asked (REQ-CMT-075). */
  private async commitOne(
    repository: Repository,
    staged: readonly string[],
    message: string,
    options: { push: boolean; allowEmpty?: boolean; noVerify?: boolean },
    busy: Busy,
    batch?: { index: number; of: number },
  ): Promise<RepositoryResult> {
    const result: RepositoryResult = {
      label: repository.identity.label,
      root: repository.workspacePath,
      fileCount: staged.length,
    };

    const hooks = read<boolean>('runGitHooks', folderScope(repository)) && options.noVerify !== true;
    const args = commitArgsFor(this.message.amendState, [
      'commit',
      ...CLEANUP_ARGS,
      '--file=-',
      ...(hooks ? [] : ['--no-verify']),
      // `git.alwaysSignOff` with the box left ticked; git adds the trailer, never twice.
      ...(this.message.signOffAtCommit ? ['--signoff'] : []),
      // An amend that leaves no changes, a message-only one or one whose
      // staged change undoes the commit's, is what was asked for; git refuses it without the flag.
      ...(options.allowEmpty === true || this.message.amendState.enabled ? ['--allow-empty'] : []),
    ]);

    // The push, read before the commit so the page can show it: straight after the commit, or
    // handed to the push dialog, or none.
    const push = options.push ? await this.directPush(repository) : null;
    const pushArgs = push && push !== 'dialog' ? push : null;
    const remote = pushArgs ? { remote: pushArgs[3] as string, branch: (pushArgs[4] as string).split(':refs/heads/')[1] ?? '' } : null;

    // Review mode: the commit, and the push that follows it, on one page.
    const amend = optionWords(args).includes('--amend');
    const git = this.repositories.git;
    const found = await planHooks(git, repository.root, [{ argv: args }, ...(pushArgs ? [{ argv: pushArgs }] : [])]);
    // REQ-CMT-095: the hooks before the commit run on the page's Resume, then the commit.
    const gate = hooks ? await commitHookGate(git, repository.root, found, args, message, args.includes('--signoff')) : null;
    // The wrappers' folder goes after the commit, whatever its outcome, and on a cancel (REQ-CMT-095).
    try {
      const commitArgs = gate ? gate.commitArgs : args;
      const at = gate ? gate.steps.length : 0;
      const steps: PlanStep[] = [
        ...(gate ? gate.steps : []),
        { title: amend ? phrase('Amend the last commit') : phrase('Commit'), executable: 'git', argv: commitArgs, cwd: repository.root, ...(gate ? {} : { stdin: stdinOf(message, 'message') }), network: false,
          ...(hooks ? { mayBeFollowedBy: [{ when: phrase('a hook rejects the commit'), then: 'stops' as const }] } : {}) },
        ...(pushArgs ? [{ title: phrase('Push'), executable: 'git' as const, argv: pushArgs, cwd: repository.root, network: true,
          mayBeFollowedBy: [{ when: phrase('the remote refuses the push'), then: 'stops' as const }] }] : []),
      ];
      // The review page is what the person sees while it is open; a progress beside it would say Commit
      // is working when it is waiting for them.
      if (git.reviewing(repository.root)) busy.done();
      const ticket = await git.review({
        id: createNonce(),
        operation: 'commit',
        repository: { root: repository.root, label: repository.identity.label },
        ...(batch ? { batch } : {}),
        steps,
        description: describeCommit({ branch: repository.state.branch ?? null, files: staged.length, amend, push: remote }),
        touches: touchesOf(staged, {
          refs: [repository.state.branch ? `refs/heads/${repository.state.branch}` : 'HEAD', ...(remote ? [`refs/remotes/${remote.remote}/${remote.branch}`] : [])],
          ...(remote ? { remote: { name: remote.remote, url: await remoteUrl(git, repository.root, remote.remote) } } : {}),
          hooks: [...found],
        }),
        ...(gate ? { hookGate: gate.hookGate } : {}),
      });
      // A page that answered without the hooks having passed made no commit (`nextState` keeps Continue off until then).
      if (ticket === 'cancel' || (gate && !gate.passed())) {
        result.cancelled = true;
        return result;
      }
      if (busy.signal.aborted) {
        result.cancelled = true;
        return result;
      }
      busy.say(vscode.l10n.t('Committing…'));

      // HEAD, read in the commit's queue slot just before git starts, so a Cancel that came after
      // git moved HEAD (in a slow post-commit hook) is reported as the commit it made, and a command ahead of
      // it that moved HEAD (a Pull) is not. Unread: the commit never started.
      let before: string | null | undefined;
      // REQ-CMT-057: the full hook output, from the stream rather than the bounded copy.
      let stderr = '';
      const committed = await this.repositories.git.run(commitArgs, {
        cwd: repository.root,
        intent: 'mutate',
        ...(gate ? {} : { stdin: message }),
        review: { ticket, step: at },
        signal: busy.signal,
        onStart: async () => {
          const head = await git.textOrNull(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: repository.root, signal: busy.signal });
          // Cancelled in this read: git does not start, and `before` stays unread.
          if (!busy.signal.aborted) before = head;
        },
        // A commit behind another command of this repository says what it waits for.
        onWait: (ahead) => busy.say(ahead === null ? vscode.l10n.t('Committing…') : vscode.l10n.t('Waiting for {0} to finish…', ahead)),
        onStderr: (chunk) => (stderr += chunk),
      });

      if (committed.hooksKilled) {
        void safeWindow.showWarningMessage(vscode.l10n.t('The commit\'s hooks did not stop within 10 seconds of Cancel and were killed. A hook may have left its work half done: check the working tree, and run git stash list.'));
      }
      if (committed.cancelled && (before === undefined || (await git.textOrNull(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: repository.root })) === before)) {
        result.cancelled = true;
        return result;
      }
      if (committed.exitCode !== 0 && !committed.cancelled) {
        result.error = stderr.trim() || `git exited with ${committed.exitCode}`;
        return result;
      }

      // The commit is made. From here an error is one of the hash or of the push, never of the commit.
      const hash = await git.textOrNull(['rev-parse', '--short', 'HEAD'], { cwd: repository.root }).catch(() => null);
      if (hash !== null) result.hash = hash.trim();

      if (options.push) try {
        // Cancel came after git made the commit; the push it asked for is not started.
        if (committed.cancelled) {
          result.notPushed = vscode.l10n.t('Commit was cancelled');
          return result;
        }
        if (!pushArgs) {
          // Handed to the push surface, which does its own review and its own reporting; also
          // where there is no remote branch to push to, so that it asks where. The commit has
          // already happened and is not undone by anything that follows.
          busy.done();
          await this.reviewPush(repository);
          return result;
        }
        // The push in its own notification, as Push's (`PushController.send`): git's progress and
        // hook lines as they come, what it waits for, and Cancel. Commit's own is down meanwhile.
        busy.done();
        const pushed = await gitProgress(
          { title: vscode.l10n.t('Pushing {0} to {1}', remote?.branch ?? '', remote?.remote ?? ''), cancellable: true },
          (progress, token) => runPush(this.repositories.git, pushArgs, {
            cwd: repository.root,
            intent: 'mutate',
            review: { ticket, step: at + 1 },
            signal: abortOn(token),
            onWait: progress.wait,
            onStderr: progressLines(progress.say),
          }),
        );
        // REQ-CMT-075: a push failure never undoes the commit that succeeded. A Cancel after git finished
        // cancels nothing (the executor keeps git's result), so a push git made is reported as made, also when Cancel
        // stopped git after the remote had moved (`afterCancel`).
        if (pushed.exitCode !== 0 && pushed.afterCancel !== 'pushed') {
          result.pushError = pushed.afterCancel === 'unknown' ? vscode.l10n.t('the push was cancelled, but {0} may already have the commits', remote?.remote ?? '')
            : pushed.cancelled ? vscode.l10n.t('the push was cancelled') : pushed.stderr.trim();
        } else {
          result.pushed = true;
        }
      } catch (error) {
        result.pushError = reasonOfError(error);
      }

      return result;
    } finally {
      // A folder that stays behind does not change what became of the commit.
      await gate?.dispose().catch(() => undefined);
    }
  }

  /**
   * REQ-CMT-073: one notification, itemised — never one per repository, and never awaited.
   *
   * `present` resolves when the user picks an action or dismisses the notification, so
   * awaiting it left `gongjubao.commit` pending indefinitely: the commit was written,
   * git had moved HEAD, and the command that did it never resolved. Anything sequenced
   * after a commit would have waited on a notification.
   */
  private report(results: readonly RepositoryResult[], hidden = 0): void {
    const failed = results.filter((result) => result.error !== undefined);
    const notification = summarise(results, failed.length > 0 ? [] : [ACTIONS.viewCommits, ACTIONS.undo]);
    // REQ-CMT-082: what Commit left out is said where it says what it committed.
    const handlers: Record<string, () => Promise<void>> = {};
    if (hidden > 0 && notification.detail?.[0] !== undefined) {
      notification.detail = [phrase('{0}. {1}', notification.detail[0], notCommitted(hidden)), ...notification.detail.slice(1)];
      notification.actions = [...notification.actions, { id: 'hiddenChanges', title: vscode.l10n.t('Hidden Changes…') }];
      handlers.hiddenChanges = async () => { await vscode.commands.executeCommand('gongjubao.hiddenChanges'); };
    }

    const entryId = this.console.lastEntryId;
    if (entryId !== undefined) notification.consoleEntryId = entryId;

    // A hook that failed produced output worth more than one line of a notification.
    for (const result of failed) {
      if ((result.error ?? '').split('\n').length > 2) {
        void this.reportFailure(result.error ?? '', 1);
        break;
      }
    }

    void present(notification, this.console, handlers);
  }

  /** Hook output in full, in a document rather than a notification that would clip it. */
  private async reportFailure(stderr: string, exitCode: number): Promise<void> {
    const text = stderr.trim();
    const short = reasonOf(text) || `git exited with ${exitCode}`;

    if (text.split('\n').length <= 2 && text.length < 200) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not commit: {0}.', short));
      return;
    }

    const show = 'Show Output';
    const choice = await safeWindow.showErrorMessage(vscode.l10n.t('Could not commit: {0}.', short), show);
    if (choice !== show) return;

    const document = await vscode.workspace.openTextDocument({
      content: `git commit exited with ${exitCode}\n\n${text}\n`,
      language: 'plaintext',
    });
    await vscode.window.showTextDocument(document, { preview: false });
  }

  /** REQ-CMT-060, REQ-CMT-061: never silent, and the count is always stated. */
  async rollback(targets: readonly RollbackTarget[]): Promise<void> {
    if (targets.length === 0) return;

    const whole = planRollback(targets);
    if (nothingToRollBack(whole)) {
      void safeWindow.showInformationMessage(localise(NOTHING_TO_ROLL_BACK));
      return;
    }
    let deleteUntracked = false;

    if (whole.deleteUntracked.length > 0) {
      const { label, text } = deleteButton(whole);
      const option = localise(label);
      const picked = await safeWindow.showWarningMessage(
        localise(text),
        { modal: true, detail: rollbackDetail(whole, true, targets) },
        'Rollback',
        option,
      );
      if (picked === undefined) return;
      deleteUntracked = picked === option;
    } else {
      // REQ-CMT-061: no "don't ask again", ever, for whole-file rollback.
      const picked = await safeWindow.showWarningMessage(
        localise(confirmationMessage(whole, false)),
        { modal: true, detail: rollbackDetail(whole, false, targets) },
        'Rollback',
      );
      if (picked !== 'Rollback') return;
    }
    await this.rollbackConfirmed(targets, deleteUntracked);
  }

  /** The rollback itself, once a confirmation has named `targets` and said yes: `rollback`'s, or the Changes view's own. */
  async rollbackConfirmed(targets: readonly RollbackTarget[], deleteUntracked: boolean): Promise<void> {
    // Rollback fans out like everything else: each file is restored in the repository
    // that owns it (REQ-GIT-034), but the user is asked once about the whole selection.
    const byRepository = new Map<string, RollbackTarget[]>();
    for (const target of targets) {
      const owner = target.owner ?? this.repositories.resolver.resolve(target.path)?.root ?? '';
      byRepository.set(owner, [...(byRepository.get(owner) ?? []), target]);
    }

    const failures: string[] = [];
    const owners = [...byRepository].flatMap(([root, owned]) => {
      const repository = this.repositories.all.find((candidate) => candidate.workspacePath === root);
      return repository ? [{ repository, owned }] : [];
    });
    const each = owners.map(({ repository, owned }) => {
      const plan = planRollback(owned);
      return { repository, owned, root: repository.root, plan, changes: rollbackChanges(plan, deleteUntracked) };
    });
    await this.repositories.expected.inTurn(each, async ({ repository, owned, plan }, index, approved) => {
      const steps = rollbackSteps(plan, deleteUntracked);
      if (steps.length === 0) return 'done';
      // Review mode: one page per repository ("Repository 2 of 3"), the confirmation first.
      const ticket = await this.repositories.git.review({
        id: createNonce(),
        operation: 'rollback',
        repository: { root: repository.root, label: repository.identity.label },
        ...(owners.length > 1 ? { batch: { index: index + 1, of: owners.length } } : {}),
        steps: steps.map((argv) => ({ title: rollbackStepTitle(argv), executable: 'git', argv, cwd: repository.root, network: false })),
        description: describeRollback({ files: new Set(owned.map((target) => target.path)).size, deletes: deleteUntracked && steps.some((argv) => argv[0] === 'clean') }),
        touches: touchesOf(affectedPaths(plan, deleteUntracked), { refs: [], hooks: await planHooks(this.repositories.git, repository.root, steps.map((argv) => ({ argv }))) }),
      });
      if (ticket === 'cancel') {
        // Cancel stops the rest; the repositories before it are rolled back, and said to be.
        const rest = owners.slice(index).map((each) => each.repository.identity.label);
        if (index > 0) void safeWindow.showInformationMessage(vscode.l10n.t('Rollback was cancelled; not rolled back: {0}.', rest.join(', ')));
        return 'stop';
      }

      approved();
      for (const [step, args] of steps.entries()) {
        // A failure in one repository does not stop the others (REQ-CMT-072's principle), nor does a git that did not
        // start: the system refuses a command line that is too long.
        const result = await this.repositories.git.run(args, { cwd: repository.root, intent: 'mutate', review: { ticket, step } })
          .catch((error: unknown) => ({ exitCode: null, stderr: error instanceof Error ? error.message : String(error) }));
        if (result.exitCode !== 0) {
          failures.push(`${repository.identity.label}: ${result.stderr.trim()}`);
          return 'failed';
        }
      }
      return 'done';
    }, owners.some(({ repository }) => this.repositories.git.reviewing(repository.root)));
    if (failures.length > 0) {
      void safeWindow.showErrorMessage(localise(rollbackFailed(failures)));
    }
  }
}

/**
 * The confirmation's list, and for a submodule pointer what Rollback does to it:
 * `restore` resets the commit the host records, in the index and HEAD's tree;
 * the submodule's own checkout and work are not touched, so a pointer that differs only there is
 * not changed at all.
 */
function rollbackDetail(plan: Parameters<typeof affectedPaths>[0], deleteUntracked: boolean, targets: readonly RollbackTarget[]): string {
  const paths = affectedPaths(plan, deleteUntracked).join('\n');
  return targets.some((target) => target.pointer)
    ? `${paths}\n\n${localise(POINTER_NOTE)}`
    : paths;
}

/** What Commit reports of a repository where it made no commit. */
const unmade = (entry: { repository: Repository; paths: readonly string[] }): RepositoryResult =>
  ({ label: entry.repository.identity.label, root: entry.repository.workspacePath, fileCount: entry.paths.length });

const reasonOfError = (error: unknown): string => reasonOf(error instanceof Error ? error.message : String(error));

/** The first line of an error or of git's output, without the full stop the sentence around it adds. */
function reasonOf(text: string): string {
  return withoutPeriod(text.trim().split('\n')[0] ?? '');
}

/**
 * Commit's progress notification, up while Commit works and down while it waits for the
 * person (a modal, the review page, the push dialog); `say` puts it up again with the step now running.
 */
class Busy {
  private shown: { end: () => void; progress?: GitProgress } | null = null;
  private message = '';
  private readonly cancel = new AbortController();
  /** The repositories to commit to, and what they and the message were at the first question over the page. */
  repositories: readonly Repository[] = [];
  asked: Now | undefined;

  /** `page`: the view where Commit was started, which asks its questions. */
  constructor(readonly page?: Asking) {}

  /**
   * Cancel on the notification. It stops the commit git runs (its hooks with it, as
   * Ctrl+C at the command line does: git removes its lock files on SIGTERM), and nothing after it.
   */
  get signal(): AbortSignal {
    return this.cancel.signal;
  }

  say(message: string): void {
    this.message = message;
    if (this.shown) {
      this.shown.progress?.say(message);
      return;
    }
    let end!: () => void;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const shown: NonNullable<Busy['shown']> = { end };
    this.shown = shown;
    // The seconds, Show Output, and Cancel.
    void gitProgress({ title: vscode.l10n.t('Commit'), cancellable: true }, (progress, token) => {
      shown.progress = progress;
      token.onCancellationRequested(() => this.cancel.abort());
      progress.say(this.message);
      return ended;
    });
  }

  done(): void {
    this.shown?.end();
    this.shown = null;
  }

  /**
   * Down while `ask` waits for the person. Not put up again here: Commit calls `resume` when the
   * answer lets it go on, so a Cancel never shows the progress again before it ends.
   */
  pause<T>(ask: () => Thenable<T>): Thenable<T> {
    this.done();
    return ask();
  }

  /** Up again, with the step it said last, after a `pause` whose answer goes on. */
  resume(): void {
    if (!this.shown && this.message !== '') this.say(this.message);
  }
}
