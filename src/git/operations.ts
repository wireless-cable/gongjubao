import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { readFile, readdir, readlink, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { stashMessage, findStash } from '../core/sync/update';
import { stashListArgs, parseStashList, stashDropArgs, dropConfirmation, dropDetail, DROP_BUTTON, trackedStatusArgs, keptInTheWay, unmerged, rebaseDirt, REBASE_STATUS_ARGS, SUBMODULE_RECURSE_ARGS } from '../core/stash/stash';
import { pushedProbeArgs, isProtected, type PublishedCheck } from '../core/commit/amend';
import { read, folderScope } from '../settings';
import { branchListArgs, parseBranchRefs, type BranchRef } from '../core/branches/popup';
import { gitReason } from '../core/git/delimited';
import type { GitExecutor, ReviewOption, RunOptions, RunResult } from './executor';
import { readOnlyRefusal } from '../core/git/invocation';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { ConflictSource } from '../core/conflicts/framing';
import { pasteLine, type PasteLine } from '../core/review/quote';
import { copyCommands } from '../notify/copy-command';
import { conflictedEntries } from '../core/repository/status';
import type { OperationKind } from '../core/repository/operation';
import { safeWindow } from '../notify/messages';
import { localise } from '../l10n';
import { COMMENT_QUERY, commentMarkerFor } from '../core/commit/message';
import { parseVersion } from '../core/git/pathspec';
import { isWithin } from '../core/workspace/paths';
import { shellQuote } from '../core/rewrite/sequencer-env';
import { onHeadArgs } from '../core/rewrite/guard';
import { batchSsh } from '../core/sync/push';
import { RECORD_ARGS, strandedAutostash } from '../core/sync/rebase-run';
import { incomingMarksOf, markedInTheWay, sayTaken, takeIncoming } from './incoming';
import type { Taken } from '../core/changes/incoming';

/**
 * Git operations more than one surface needs, each of which was written more than once
 * before it was written here.
 *
 * Nothing in this file decides anything: it is the glue between a domain rule and the
 * executor, at the point where several adapters were about to disagree with each other.
 */

/**
 * Refuse an action that writes, when the workspace is not trusted (REQ-ARC-041).
 *
 * The requirement's acceptance is that in an untrusted workspace read-only surfaces work
 * and **every mutating command is disabled with an explanatory message** — and the
 * manifest repeats that promise to the user in `capabilities.untrustedWorkspaces`.
 *
 * `GitExecutor` enforces it for anything that reaches git, by refusing `intent: 'mutate'`.
 * What it cannot see is a command that writes to the working tree *without* going through
 * git, and the sweep at 36 packages found three: launching an external merge tool, which
 * hands the tool the working-tree file as its output; Get Version, which overwrites a file
 * with its content at a revision; and Add to .gitignore, which appends to a tracked file.
 * All three were reachable in an untrusted workspace.
 *
 * One helper rather than three checks, so the rule is stated once and a fourth writer has
 * somewhere obvious to ask. `warning`, when given, is the whole localized text, for an action that cannot be one
 * word put into the shared sentence. `at`: the repository that the action is for. When it is read-only, the action is refused
 * as in an untrusted workspace, and the message names it and offers to trust it (`safeWindow`).
 */
export function refuseWhenUntrusted(action: string, warning?: string, at?: { readonly git: Pick<GitExecutor, 'trusts'>; readonly root: string }): boolean {
  if (vscode.workspace.isTrusted) {
    if (at === undefined || at.git.trusts(at.root)) return false;
    void safeWindow.showWarningMessage(vscode.l10n.t('{0} was not started. {1}.', action, readOnlyRefusal(at.root)));
    return true;
  }
  void safeWindow.showWarningMessage(
    warning ?? vscode.l10n.t('{0} does not run in an untrusted workspace. Trust this folder to enable it.', action),
  );
  return true;
}

/**
 * Bridge VS Code's cancellation token to the `AbortSignal` the executor takes
 * (REQ-ARC-025).
 *
 * Six surfaces opened a progress notification and repeated the same two lines. The
 * controller has to outlive the expression, which is why this is a function and not an
 * inline `new AbortController().signal`.
 */
export function abortOn(token: vscode.CancellationToken): AbortSignal {
  const controller = new AbortController();
  token.onCancellationRequested(() => controller.abort());
  return controller.signal;
}

/** How long the user waits, after a Cancel of a push, for what the remote has. */
const PUSH_CHECK_MS = 5000;

/** The last line of `git push`'s pack progress: all of it. A hook's line such as "Total 5 tests" is not one. */
const PACK_SENT = /^Total \d+ \(delta \d+\), reused \d+ \(delta \d+\)/m;

/**
 * An environment in which git and its ssh fail where they would ask: no askpass program, no window of Git Credential
 * Manager, no passphrase or host key question. The user's own ssh command is kept, in the order git looks for it.
 * What an agent or a security key asks in a window of its own is out of reach here.
 */
async function noPromptEnv(git: GitExecutor, cwd: string): Promise<Record<string, string>> {
  const configured = async (key: string) => (await git.textOrNull(['config', '--get', key], { cwd }))?.trim();
  const ssh = process.env.GIT_SSH_COMMAND
    || await configured('core.sshCommand')
    || (process.env.GIT_SSH ? shellQuote(process.env.GIT_SSH) : 'ssh');
  return {
    GIT_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
    GIT_SSH_COMMAND: batchSsh(ssh, process.env.GIT_SSH_VARIANT || await configured('ssh.variant') || ''),
  };
}

/** A cancelled push that git may have finished at the remote. */
interface LateCancel {
  afterCancel: 'pushed' | 'unknown';
  /** Whether a fetch reads the URL that was pushed to, so that it shows what the remote has. */
  fetchShows: boolean;
}

/**
 * Runs `args` (`pushArgs` or `upstreamPushArgs`: the remote and one refspec come last). `afterCancel` is set when Cancel
 * stopped git after it had sent a pack. The remote moves its branch before git ends (its hooks and its answer
 * come after), so the remote is asked: `pushed` when its branch is at the commit, else `unknown`, as the remote may
 * still be at work. Before git's `Total` line nothing was sent that a branch could move to, and no question is asked.
 * That line can also be the pack of a submodule, or of a push that a hook started, so `unknown` says only "may".
 * Tags are not looked up: a push with a tag mode is `unknown`.
 * The URLs git pushed to are asked, not the remote's name: `ls-remote` reads a name as its fetch URL, which can be
 * another server (`remote.<name>.pushurl`, `url.<base>.pushInsteadOf`).
 */
export async function runPush(git: GitExecutor, args: readonly string[], options: Parameters<GitExecutor['run']>[1]): Promise<RunResult & Partial<LateCancel>> {
  const { cwd } = options;
  const [remote, refspec] = args.slice(-2) as [string, string];
  const colon = refspec.indexOf(':');
  const target = refspec.slice(colon + 1);
  let sent = false;
  let local = '';
  const result = await git.run(args, {
    ...options,
    // What git is about to send: the branch can move on while the push runs.
    onStart: async (seen, signal) => {
      await options.onStart?.(seen, signal);
      local = await resolveRef(git, cwd, refspec.slice(0, colon), options.signal);
    },
    onStderr: (text) => {
      sent ||= PACK_SENT.test(text);
      options.onStderr?.(text);
    },
  });
  if (!result.cancelled || result.exitCode === 0 || !sent) return result;
  const signal = AbortSignal.timeout(PUSH_CHECK_MS);
  const late: LateCancel = { afterCancel: 'unknown', fetchShows: false };
  const ask = async () => {
    const urlsOf = async (...which: string[]) =>
      ((await git.textOrNull(['remote', 'get-url', ...which, '--all', '--end-of-options', remote], { cwd, signal })) ?? '').split('\n').filter(Boolean);
    const [urls, [fetched]] = await Promise.all([urlsOf('--push'), urlsOf()]);
    late.fetchShows = urls.length > 0 && urls.every((url) => url === fetched);
    if (urls.length === 0 || args.includes('--tags') || args.includes('--follow-tags')) return;
    const env = await noPromptEnv(git, cwd);
    const there = await Promise.all(urls.map((url) =>
      git.textOrNull(['-c', 'credential.interactive=false', 'ls-remote', '--end-of-options', url, target], { cwd, signal, env })));
    if (local !== '' && there.every((listed) => (listed ?? '').split('\n').includes(`${local}\t${target}`))) late.afterCancel = 'pushed';
  };
  // The limit holds for the user also when a process that the abort does not reach keeps git's output open.
  await Promise.race([ask().catch(() => undefined), new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }); })]);
  return { ...result, ...late };
}

/**
 * The SHA a ref names, or `''` where there is no such ref.
 *
 * **`--verify` is not optional here**, and that was measured rather than chosen. `git
 * rev-parse --end-of-options <ref>` **echoes the flag on stdout, on success**, so the
 * answer arrives as `"--end-of-options\n<sha>"` — measured on git 2.55. `rev-parse` is
 * plumbing and prints back arguments it does not consume; every other command this
 * extension passes the flag to swallows it silently. `--verify` makes it print exactly
 * the SHA, and nothing at all for a ref that is not there.
 *
 * Five call sites spelled that argument list out and three of them repeated the paragraph
 * above word for word — checkout, delete and Update Project. A measurement copied by hand
 * into three files is a measurement that will be corrected in one of them.
 *
 * The empty answer *is* the answer, so no exit code is read: `--verify` exits non-zero
 * for exactly the case that returns `''`, and every caller already branches on the empty
 * string.
 */
/**
 * Every branch ref of a repository in one invocation, or none with the reason shown (the
 * Branches popup and New Branch share it).
 *
 * The exit code is read, not only the records: `records` answers `[]` on failure, so a rejected
 * argument list looked like a repository with no branches — how a `-z` git does not accept went
 * unnoticed for four packages — and REQ-BRN-011's duplicate-name check would let a duplicate by.
 */
export async function listBranchRefs(git: GitExecutor, cwd: string): Promise<BranchRef[]> {
  const listed = await git.records(branchListArgs(), { cwd });
  if (listed.exitCode !== 0) {
    void safeWindow.showErrorMessage(vscode.l10n.t('Could not list branches: {0}.', gitReason(listed)));
    return [];
  }
  return parseBranchRefs(listed.records);
}

export async function resolveRef(git: GitExecutor, cwd: string, ref: string, signal?: AbortSignal): Promise<string> {
  const out = await git.text(['rev-parse', '--verify', '--end-of-options', ref], { cwd, ...(signal ? { signal } : {}) });
  return out.trim();
}

/**
 * Stash everything under a name, and hand back the ref that names it (REQ-SYN-022).
 *
 * The ref, never an index. `stash@{0}` is a position, and between the push and the pop
 * the user — or another window — may have made an entry of their own; popping by
 * position then restores somebody else's work over theirs, which is a failure nobody
 * would attribute to the pull or checkout that caused it. That defect was found in
 * `Puller` after `Updater` had already been written correctly, which is the argument for
 * there being one of these.
 *
 * `pushed` is git's own result, so a caller can report git's words rather than a
 * paraphrase (REQ-GIT-025). A `ref` of `null` after a successful push means the entry was
 * made and could not be found again: still recoverable by hand, so not a failure.
 *
 * A failed push can still have made its entry: on git 2.25 and 2.29 a `stash push --keep-index`
 * with a typechange among its paths saves the entry, then fails ("wrong type") with the changes left
 * staged. So `refs/stash` is read after a failure too, and
 * `ref` names the entry whenever it moved; a caller that reports the failure names it.
 */
export async function stashAll(
  git: GitExecutor,
  repository: Repository,
  message = stashMessage(repository.identity.label),
  review?: ReviewOption,
  /** The push itself, when it is not everything (REQ-CNF-050's `stashUnstagedArgs`). */
  args = stashAllArgs(message),
  /** What the push checks in its own job, and the signal that then stops it. */
  start?: Pick<RunOptions, 'signal' | 'onStart'>,
): Promise<{ pushed: RunResult; ref: string | null }> {
  const before = await stashHead(git, repository);
  const pushed = await git.run(args, {
    cwd: repository.root,
    intent: 'mutate',
    ...(review ? { review } : {}),
    ...start,
  });
  if (pushed.cancelled) return { pushed, ref: null };
  // The entry is its commit, read straight after the
  // push; a position (`stash@{0}`) is somebody else's entry as soon as anything else stashes. An
  // unchanged `refs/stash` means nothing was stashed, and `ref` is null: there is nothing to pop.
  const after = await stashHead(git, repository);
  return { pushed, ref: after !== '' && after !== before ? after : null };
}

/** `stashAll`'s command, for a plan that shows it before it runs (review mode). */
export function stashAllArgs(message: string): string[] {
  return ['stash', 'push', '--include-untracked', '-m', message];
}

function stashHead(git: GitExecutor, repository: Repository): Promise<string> {
  return git.text(['rev-parse', '--verify', '--quiet', 'refs/stash'], { cwd: repository.root }).then((out) => out.trim());
}

/** The dirty probe of what git runs as a rebase (`rebaseDirt`), read now: the status, submodules included, and `submodule.recurse`. */
export async function readRebaseDirt(git: GitExecutor, root: string): Promise<{ dirty: boolean; pointers: string[] }> {
  const [status, recurse] = await Promise.all([git.textOrNull(REBASE_STATUS_ARGS, { cwd: root }), git.textOrNull(SUBMODULE_RECURSE_ARGS, { cwd: root })]);
  return rebaseDirt(status, recurse?.trim() === 'true');
}

/**
 * What `popStash` did beyond git's exit code. `staging`: the changes are back but unstaged and the
 * entry is kept (exit 0). `untracked`: the tracked changes are back, an untracked file of the entry
 * is in the way, and the entry is kept (git exits 128). `both`: the fallback's apply, the tracked
 * changes back but unstaged, and an untracked file in the way (measured, git 2.56). `nothing`: an untracked file in
 * the way and the tracked status unchanged, as git 2.25-2.29 leave it (`keptInTheWay`). Either way the caller calls
 * `offerKeptStash` and never advises `git stash apply`: after the others it would apply the tracked changes a second
 * time, and for `nothing` git 2.25-2.29 refuse it as they refused the pop.
 */
export type KeptBecause = 'staging' | 'untracked' | 'both' | 'nothing';

export interface PopResult extends RunResult {
  readonly kept?: KeptBecause;
  /** REQ-SYN-043: the marked files that took the incoming version; the caller says them (`sayTaken`). */
  readonly taken?: readonly Taken[];
}

/** git's words when an untracked file of the entry already exists (it has restored the tracked changes). */
export const UNTRACKED_IN_THE_WAY = /could not restore untracked files from stash/i;

/**
 * Pop the entry `stashAll` made, by its commit: its position is found in the list just
 * before the pop, so a stash made in between is never popped in its place. With no entry (`null`,
 * nothing was stashed) nothing is popped; an entry no longer listed is reported, not guessed at.
 *
 * With `--index`, so what was staged comes back
 * staged; `stash push` always records the index. Where git cannot put the index back
 * (*"conflicts in index. Try without --index."*, the entry kept), the entry is applied
 * without `--index` and **kept**, because a pop would drop the only record of what was staged; the
 * caller says so (`offerKeptStash`).
 *
 * `marks` (`incomingMarksOf`): the marked files that git could not combine then take the incoming version
 * (`takeIncoming`), in the same queued job. Not passed by a checkout, which brings nothing in.
 */
export async function popStash(git: GitExecutor, repository: Repository, sha: string | null, marks: readonly string[] = []): Promise<PopResult> {
  if (sha === null) return { exitCode: 0, commandLine: '', stderr: '', cancelled: false, durationMs: 0 };
  // What is tracked before the pop and after it (or after the fallback's apply), all read in its one queued job,
  // so that an untracked file in the way can tell whether git put the tracked changes back (2.44 and later) or
  // stopped before them (2.25-2.29), and no mutation of ours lands between the pop and that read.
  let before: string | null = null;
  return git.runPlanned(repository.root, 'stash pop', async (read) => {
    before = await read(trackedStatusArgs());
    // Found and popped in one queued job, so none of our own stashes can move it in between.
    const ref = findStash((await read(['stash', 'list', '--format=%gd %H'])) ?? '', sha);
    return ref
      ? { args: ['stash', 'pop', '--index', '--end-of-options', ref] }
      : { exitCode: 1, commandLine: 'git stash pop', stderr: `the stash ${sha} is no longer in the stash list`, cancelled: false, durationMs: 0 };
  }, async (withIndex, read, mutate): Promise<PopResult> => {
    let indexBack = false;
    const settle = async (): Promise<PopResult> => {
      const inTheWay = async (result: RunResult, restored: 'untracked' | 'both'): Promise<PopResult> => {
        const kept = keptInTheWay(before, await read(trackedStatusArgs()), restored);
        return kept ? { ...result, kept } : result;
      };
      if (withIndex.exitCode === 0) return withIndex;
      if (UNTRACKED_IN_THE_WAY.test(withIndex.stderr)) {
        indexBack = true;
        return inTheWay(withIndex, 'untracked');
      }
      if (!/Try without --index/i.test(withIndex.stderr)) return withIndex;
      // By its commit: `apply` needs no position, and nothing is dropped.
      const applied = await mutate(['stash', 'apply', '--end-of-options', sha]);
      if (applied.exitCode === 0) return { ...applied, kept: 'staging' };
      return UNTRACKED_IN_THE_WAY.test(applied.stderr) ? inTheWay(applied, 'both') : applied;
    };
    const settled = await settle();
    // An entry that was unmerged before the pop is not the pop's.
    if (settled.exitCode === 0 || before === null || unmerged(before)) return settled;
    return (await takeIncoming(read, mutate, repository, sha, marks, settled, indexBack)) ?? settled;
  });
}

/**
 * REQ-SYN-043: git's own autostash, when it could not put it back: the marked files take the incoming version, as
 * after `popStash`. `before` is the stash list (`RECORD_ARGS.stashes`) read before the command. True when that entry is
 * dealt with: dropped, or kept and said here.
 */
export async function takeStranded(git: GitExecutor, repository: Repository, before: string | null): Promise<boolean> {
  const marks = incomingMarksOf(repository);
  if (marks.length === 0 || before === null) return false;
  const sha = strandedAutostash(before, (await git.textOrNull(RECORD_ARGS.stashes, { cwd: repository.root })) ?? before);
  if (sha === null) return false;
  const failed: PopResult = { exitCode: 1, commandLine: '', stderr: '', cancelled: false, durationMs: 0 };
  const done: PopResult = await git.runPlanned(repository.root, 'stash drop', async (read, mutate) =>
    (await takeIncoming(read, mutate, repository, sha, marks, failed, false)) ?? failed);
  if (done.taken?.length) void sayTaken(repository, done.taken);
  if (done.kept) void offerKeptStash(git, repository, sha, done.kept);
  return done.exitCode === 0 || done.kept !== undefined;
}

/** The stash list for `takeStranded`, read only where there is a mark. */
export async function stashesBefore(git: GitExecutor, repository: Repository): Promise<string | null> {
  return incomingMarksOf(repository).length === 0 ? null : git.textOrNull(RECORD_ARGS.stashes, { cwd: repository.root });
}

/**
 * REQ-SYN-043: `run`, a merge, pull or rebase, and when git refuses it only because of marked files, again with the
 * changes set aside, without a question; they are put back after it (`restoreAside`). Any other refusal is the caller's.
 */
export async function runTaking(repositories: RepositoryManager, repository: Repository, operation: string, run: () => PromiseLike<RunResult>): Promise<RunResult> {
  const git = repositories.git;
  const before = await stashesBefore(git, repository);
  const first = await run();
  await takeStranded(git, repository, before);
  if (first.exitCode === 0 || first.cancelled || !(await markedInTheWay(git, repository, first.stderr))) return first;
  // The changes can be the resolution of an open operation: never stashed from under it.
  if (await openOperation(repositories, repository.root)) return first;
  const { pushed, ref } = await stashAll(git, repository);
  const aside = ref === null ? null : { root: repository.root, sha: ref, operation, incoming: true as const };
  if (aside === null || pushed.exitCode !== 0) {
    if (pushed.exitCode !== 0) void stashPushFailed(repository, vscode.l10n.t('Could not stash your changes: {0}.', gitReason(pushed)), ref);
    return first;
  }
  let ended = false;
  try {
    const again = await run();
    ended = again.exitCode === 0;
    return again;
  } finally {
    if (!(await keptWhileStopped(repositories, aside, ended))) void (await restoreAside(repositories, aside)).said;
  }
}

/**
 * A pop that kept its entry (`PopResult.kept`), said in the `Could not …` shape, with the entry one
 * click away. Drop Stash asks first, naming the entry, as the stash list's Drop does (REQ-SHV-005),
 * and drops it by its commit, found again in the same queued job. `{ text }`: another message
 * that keeps an entry, with the same two buttons (REQ-CNF-050's restore that did not run or fit), and
 * with `copy` a third, Copy Restore Command, that puts that command on the clipboard; `leaves` names the file that
 * it leaves in the git directory.
 */
export async function offerKeptStash(git: GitExecutor, repository: Repository, sha: string, kept: KeptBecause | { text: string; copy?: PasteLine | PasteLine[]; leaves?: string; show?: false; drop?: false }): Promise<void> {
  const short = sha.slice(0, 12);
  const show = vscode.l10n.t('Show Stash');
  const drop = vscode.l10n.t('Drop Stash');
  const copy = vscode.l10n.t('Copy Restore Command');
  // For `nothing` the entry is the only copy, so no Drop Stash; and no restore command either, because on git
  // 2.25-2.29 `stash apply --index` of that entry fails the same way (measured).
  const command = typeof kept === 'object' ? kept.copy : undefined;
  const text = typeof kept === 'object' ? kept.text : kept === 'staging'
    ? vscode.l10n.t('Restored your changes, but not which of them were staged: git could not restore the staging. The stash {0} is kept; drop it when you have checked.', short)
    : kept === 'untracked'
      ? vscode.l10n.t('Restored your changes, except the untracked files of the stash that already exist here: those were left as they are. The stash {0} is kept with its copies of them; drop it when you have compared them.', short)
      : kept === 'both'
        ? vscode.l10n.t('Restored your changes, but not which of them were staged: git could not restore the staging. The untracked files of the stash that already exist here were left as they are. The stash {0} is kept with its copies of them; drop it when you have compared them.', short)
        : vscode.l10n.t('Could not put your changes back: some untracked files of the stash {0} already exist here, and git restored none of your tracked changes. Everything is kept in that stash, staging included. To put it back, first move every untracked file of that stash out of the way, those this attempt has just restored too: git restores the stash only when none of them is here.', short);
  const dropOffered = typeof kept === 'object' ? kept.drop !== false : kept !== 'nothing';
  const picked = await safeWindow.showWarningMessage(text, ...(typeof kept === 'object' && kept.show === false ? [] : [show]), ...(dropOffered ? [drop] : []), ...(command ? [copy] : []));
  if (command && picked === copy) {
    if (!(await copyCommands(...[command].flat()))) return;
    const leaves = typeof kept === 'object' ? kept.leaves : undefined;
    void vscode.window.setStatusBarMessage(leaves === undefined ? vscode.l10n.t('Copied the command that restores the stash {0}.', short)
      : vscode.l10n.t('Copied the commands that restore the stash {0}. They leave the file {1} in the git directory.', short, leaves), leaves === undefined ? 5000 : 10_000);
    return;
  }
  if (picked === show) {
    await vscode.commands.executeCommand('gongjubao.showStash', { root: repository.root });
    return;
  }
  if (picked !== drop) return;
  const entry = parseStashList((await git.textOrNull(stashListArgs(), { cwd: repository.root })) ?? '').find((each) => each.sha === sha);
  if (!entry) {
    void safeWindow.showWarningMessage(vscode.l10n.t('The stash {0} is no longer in the list, so nothing was done.', short));
    return;
  }
  const confirmed = await safeWindow.showWarningMessage(
    // By its subject and commit: a position (`stash@{1}`) is stale as soon as anything else stashes.
    // The stash list's own question (REQ-SHV-005).
    localise(dropConfirmation(short)), { modal: true, detail: localise(dropDetail(entry.message.split('\n')[0] ?? '')) }, localise(DROP_BUTTON),
  );
  if (confirmed !== localise(DROP_BUTTON)) return;
  const dropped = await dropStashEntry(git, repository, sha);
  if (dropped.exitCode !== 0) {
    void safeWindow.showWarningMessage(vscode.l10n.t('Could not {0}: {1}.', vscode.l10n.t('drop the stash {0}', short), gitReason(dropped)));
  }
}

/**
 * An entry Stash and Continue made goes back once the action
 * is over, by its commit. A rebase that stopped part-way (a conflict or an edit) keeps it for the Continue or the
 * Abort that ends that rebase (`waitingAsides`); a pop that could not finish keeps it, and says where it is: never a stash left
 * unsaid. Rewrite actions and the Rebase dialog.
 */
export async function putBackAside(repositories: RepositoryManager, aside: SetAside): Promise<void> {
  await (await restoreAside(repositories, aside)).said;
}

/**
 * Where an entry waits while its rebase is stopped, for the Continue or the Abort that ends it. Set by `ConflictOperations`, which
 * holds the store; false when the operation in progress is no rebase, so nothing waits for its end.
 */
export const waitingAsides: { remember: (target: Repository, aside: SetAside) => boolean } = { remember: () => false };

/** The command that restores a whole entry, staging included: by its commit, and no drop (a bare drop takes `stash@{0}`). */
export function restoreAsideCommand(root: string, sha: string): PasteLine {
  return pasteLine([['git', '-C', root, 'stash', 'apply', '--index', sha]]);
}

/** `putBackAside`, done once the entry is back or kept; `said` ends with the message about it, which may stay open. */
export async function restoreAside(repositories: RepositoryManager, aside: SetAside): Promise<{ said?: Promise<void> }> {
  await repositories.rescan();
  const target = repositories.atRoot(aside.root);
  if (!target) return {};
  const git = repositories.git;
  const short = aside.sha.slice(0, 12);
  const kept = vscode.l10n.t('Your changes were set aside before {0} and could not be put back: they are in the stash {1}.', aside.operation, short);
  if (target.state.operation !== 'none') {
    // Nothing of it is applied yet, so restoring it by hand is the whole entry, staging included.
    const text = aside.ended !== true && waitingAsides.remember(target, aside)
      ? vscode.l10n.t('Your changes were set aside before {0}, which stopped before its end: they are in the stash {1}. They are put back when Continue finishes the rebase or Abort undoes it; if it ends another way, Copy Restore Command gives the command that restores them.', aside.operation, short)
      : kept;
    return { said: offerKeptStash(git, target, aside.sha, { text, copy: restoreAsideCommand(target.root, aside.sha), drop: false }) };
  }
  // A rewrite that stopped with HEAD still detached ("could not check <branch> out again")
  // gets no pop: the changes would land on the detached commit, not on the branch they were taken from.
  // The sentence names the state there is, not always a detached HEAD and a branch to check
  // out again: HEAD on another branch, the branch gone (a hook renamed or deleted it), or a start on a detached HEAD.
  if (aside.branch !== undefined && target.state.branch !== aside.branch) {
    const gone = aside.branch !== null && (await git.textOrNull(['rev-parse', '--verify', '-q', '--end-of-options', `refs/heads/${aside.branch}`], { cwd: target.root })) === null;
    const now = target.state.branch === null ? vscode.l10n.t('with HEAD detached') : vscode.l10n.t('with HEAD on {0}', target.state.branch);
    const text = aside.branch === null
      ? vscode.l10n.t('{0} started with HEAD detached and ended {1}, so your changes set aside before it were not put back: they are in the stash {2}. Check out the commit they were made on, then restore them from that stash.', aside.operation, now, short)
      : gone
        ? vscode.l10n.t('{0} stopped {1}, and the branch {2} it started on no longer exists (renamed or deleted), so your changes set aside before it were not put back: they are in the stash {3}. Check out the branch they belong on, then restore them from that stash.', aside.operation, now, aside.branch, short)
        : vscode.l10n.t('{0} stopped {1}, so your changes set aside before it were not put back: they are in the stash {2}. Check {3} out again, then restore them from that stash.', aside.operation, now, short, aside.branch);
    return { said: offerKeptStash(git, target, aside.sha, { text, copy: restoreAsideCommand(target.root, aside.sha), drop: false }) };
  }
  const held = await asideFiles(git, target.root, aside.sha);
  const popped = await popStash(git, target, aside.sha, aside.incoming ? incomingMarksOf(target) : []);
  await repositories.rescan();
  if (popped.taken?.length) void sayTaken(target, popped.taken);
  if (popped.kept) {
    return { said: offerKeptStash(git, target, aside.sha, popped.kept) };
  } else if (popped.exitCode === 0) {
    const files = held.filter((path) => !popped.taken?.some((each) => each.path === path));
    if (files.length === 0 && held.length > 0) return {};
    // ponytail: the first five names; a long list is the stash's own to show.
    const named = files.length > 5 ? vscode.l10n.t('{0} and {1} more', files.slice(0, 5).join(', '), files.length - 5) : files.join(', ');
    void safeWindow.showInformationMessage(vscode.l10n.t('Restored your changes to {0}.', named));
  } else {
    // Partly applied (a conflict), so no restore command: running it would apply it twice.
    return { said: offerKeptStash(git, target, aside.sha, { text: kept, drop: false }) };
  }
  return {};
}

/** A rebase's state directory is there, half made or not (an `am` has one too, which `state.operation` does not say). */
export const rebasing = (gitDir: string): boolean => existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'));

/**
 * The operation the repository at `root` has open, its state read now, or null. Asked before changes are set aside for
 * a pull: they can be the resolution of that operation, whose Continue would then drop the commit.
 */
export async function openOperation(repositories: RepositoryManager, root: string): Promise<Exclude<OperationKind, 'none'> | null> {
  await repositories.refresh(root);
  const target = repositories.atRoot(root);
  if (!target) return null;
  if (target.state.operation !== 'none') return target.state.operation;
  return rebasing(target.gitDir) ? 'rebase' : null;
}

/**
 * After a pull: true when it stopped part-way (an operation in progress, or a conflict a squash left) or, as
 * `--no-commit` asks, `ended` with its merge open, with the entry kept and said. A pop there fails, or mixes the changes into that operation. Only for an entry made
 * with no operation open (`openOperation`), so the one open now is the pull's. A rebase's Continue or Abort puts the
 * entry back (`restoreAside`); nothing does after a merge, or for `discarded` changes, so the message says when to.
 * `first` runs before that message, for one that comes before it.
 */
export async function keptWhileStopped(repositories: RepositoryManager, aside: SetAside, ended: boolean, first?: () => void): Promise<boolean> {
  await repositories.rescan();
  const state = repositories.atRoot(aside.root)?.state;
  if (!state || (state.operation === 'none' && conflictedEntries(state.status).length === 0)) return false;
  if (state.operation !== 'none' && state.operation !== 'merge' && !aside.discarded) {
    void (await restoreAside(repositories, { ...aside, incoming: true })).said;
    return true;
  }
  const short = aside.sha.slice(0, 12);
  const target = repositories.atRoot(aside.root) as Repository;
  first?.();
  void offerKeptStash(repositories.git, target, aside.sha, {
    text: state.operation === 'merge' && ended
      ? vscode.l10n.t('Your changes were set aside before {0}, which left its merge uncommitted: they are in the stash {1}. Commit or abort the merge first; then Copy Restore Command gives the command that restores them. If a file of the stash exists here by then, move it away first.', aside.operation, short)
      : state.operation === 'merge'
      ? vscode.l10n.t('Your changes were set aside before {0}, which stopped before its end: they are in the stash {1}. Commit or abort the merge first; then Copy Restore Command gives the command that restores them. If a file of the stash exists here by then, move it away first.', aside.operation, short)
      : state.operation !== 'none'
      ? vscode.l10n.t('Your changes were set aside before {0}, which stopped before its end: they are in the stash {1}. Finish or abort the {2} first; then Copy Restore Command gives the command that restores them. If a file of the stash exists here by then, move it away first.', aside.operation, short, state.operation)
      : vscode.l10n.t('Your changes were set aside before {0}, which stopped before its end: they are in the stash {1}. Commit or discard the squashed changes first; then Copy Restore Command gives the command that restores them. If a file of the stash exists here by then, move it away first.', aside.operation, short),
    copy: restoreAsideCommand(target.root, aside.sha),
    drop: false,
  });
  return true;
}

/**
 * A Stash and Continue entry, by its commit; `branch`, when given, is where HEAD was when it was made. `ended`: the
 * rebase it was made for is over, so one in progress is another, whose end it does not wait for. `incoming`: the
 * operation brings changes in (a pull, update, merge or rebase, not a rewrite of the user's own commits), so the
 * put-back takes the marked files (REQ-SYN-043), also after a wait. `discarded`: the user chose to discard the changes,
 * so nothing puts them back but the user (read by `keptWhileStopped`).
 */
export interface SetAside { root: string; sha: string; operation: string; branch?: string | null; ended?: true; incoming?: true; discarded?: true }

/**
 * The files a stash entry holds: its tracked changes (worktree and index against its base) and its untracked commit's
 * (`^3`, when it has one). `stash show --include-untracked` would say it in one, but git 2.25 to 2.29 have no such
 * option (it says "Restored your changes to ." with no names); `diff-tree` reads the same on every git.
 */
async function asideFiles(git: GitExecutor, cwd: string, sha: string): Promise<string[]> {
  const names = async (...revisions: string[]) => ((await git.textOrNull(['diff-tree', '-r', '--root', '--no-commit-id', '--name-only', '--no-renames', '-z', '--end-of-options', ...revisions], { cwd })) ?? '').split('\0').filter(Boolean);
  const [, base, index, untracked] = ((await git.textOrNull(['rev-list', '--parents', '-n', '1', '--end-of-options', sha], { cwd })) ?? '').trim().split(/\s+/);
  if (base === undefined || index === undefined) return [];
  return [...new Set([...await names(base, sha), ...await names(base, index), ...(untracked ? await names(untracked) : [])])].sort();
}

/**
 * A `stash push` that failed, said with git's reason (`text`, the caller's sentence) and the Git console
 * one click away (DESIGN.md §9.2); when git made the entry `ref` all the same (git 2.25 and 2.29 on a
 * typechange), Show Stash too. Used by Smart Checkout, Force Checkout, Smart Pull and Stash and
 * Continue.
 */
export async function stashPushFailed(repository: Repository, text: string, ref: string | null): Promise<void> {
  const show = vscode.l10n.t('Show Stash');
  const logs = vscode.l10n.t('Show Git Console');
  const picked = await safeWindow.showErrorMessage(text, ...(ref ? [show] : []), logs);
  if (picked === show) await vscode.commands.executeCommand('gongjubao.showStash', { root: repository.root });
  if (picked === logs) await vscode.commands.executeCommand('gongjubao.showConsole');
}

/** Drop the entry with commit `sha`, found by its commit in the same queued job, never by a position. */
export function dropStashEntry(git: GitExecutor, repository: Repository, sha: string): Promise<RunResult> {
  return git.runPlanned(repository.root, 'stash drop', async (read) => {
    const ref = findStash((await read(['stash', 'list', '--format=%gd %H'])) ?? '', sha);
    return ref
      ? { args: stashDropArgs(ref) }
      : { exitCode: 1, commandLine: 'git stash drop', stderr: `the stash ${sha} is no longer in the stash list`, cancelled: false, durationMs: 0 };
  });
}

/**
 * REQ-CNF-030: a stash apply that stopped on a conflict — Unstash, or the restore after a
 * smart pull or checkout — noted for Resolve Conflicts, which cannot otherwise tell it from
 * any other conflict git keeps no marker for. Call it after the rescan, so the paths are
 * the ones this apply left.
 */
export function noteConflictSource(manager: RepositoryManager, root: string, source: ConflictSource): void {
  const now = manager.all.find((each) => each.root === root);
  manager.conflictNotes.set(root, {
    source,
    paths: now ? conflictedEntries(now.state.status).map((entry) => entry.path) : [],
  });
}

/**
 * Whether this branch's tip is already published, and whether it is protected
 * (REQ-CMT-046, REQ-APL-013).
 *
 * The commit runner and the message editor held byte-identical copies, and the rebase
 * guard held two thirds of one. Three readings of "has this been pushed" is three chances
 * to warn about a rewrite in one place and not another.
 */
export async function publishedCheck(git: GitExecutor, repository: Repository): Promise<PublishedCheck> {
  const pushed = await git.run(pushedProbeArgs(), { cwd: repository.root });
  return {
    branch: repository.state.branch,
    protectedBranch: isProtected(repository.state.branch, read<string[]>('protectedBranches', folderScope(repository))),
    pushed: pushed.exitCode === 0,
    upstream: repository.state.upstream,
  };
}

/**
 * Which repository an argument-less command acts on (REQ-EDT-054, REQ-GIT-034).
 *
 * A guessed `repository ?? this.repositories.all[0]` acts in whichever repository discovery
 * happens to list first, silently: in a monorepo with subrepos, a new branch lands in a
 * repository the file does not belong to.
 *
 * **Asked, not guessed.** With one repository there is nothing to ask and nothing changes.
 * With several and none named, a wrong answer here is a branch or a stash in a repository
 * nobody looked at, which goes unnoticed and is found later by someone else; a quick pick is
 * two keystrokes. Cancelling returns `undefined`, and the caller already handles that — it is
 * the same shape as an empty workspace.
 *
 * The caller passing a repository is always preferred, which is why the Explorer submenu
 * scopes through `invokedOn` rather than through this: REQ-EDT-054 wants the clicked file's
 * repository *used*, not asked about.
 *
 * Every argument-less command routes through here; none guesses.
 */
export async function resolveRepository(
  repositories: { readonly all: readonly Repository[] },
  repository?: Repository,
): Promise<Repository | undefined> {
  if (repository) return repository;
  const all = repositories.all;
  if (all.length <= 1) return all[0];

  const picked = await vscode.window.showQuickPick(
    all.map((candidate) => ({ label: candidate.identity.label, description: candidate.root, candidate })),
    {
      title: vscode.l10n.t('Repository'),
      placeHolder: vscode.l10n.t('Select a repository: this workspace has more than one, and the command acts on one'),
    },
  );
  return picked?.candidate;
}

/**
 * The lock files a git leaves in a git directory, relative to it: `index.lock`,
 * `CHERRY_PICK_HEAD.lock`, … at the top, and the ref store's own under `refs/` (files backend,
 * `refs/heads/main.lock`) and `reftable/` (`reftable/tables.list.lock`).
 *
 * ponytail: those three places only. `objects/` is never walked (its size), nor `worktrees/` and
 * `modules/` (another checkout's git, which the process check cannot see); for a linked
 * worktree, whose git directory holds no `refs/` or `reftable/`, the ref store's locks in the
 * common directory are not looked for. Upgrade: walk `git rev-parse --git-common-dir` too.
 */
export async function lockFiles(gitDir: string): Promise<string[]> {
  const found: string[] = [];
  for (const sub of ['', 'refs', 'reftable']) {
    const names = await readdir(join(gitDir, sub), { recursive: sub !== '' }).catch((): string[] => []);
    found.push(...names.filter((name) => name.endsWith('.lock')).map((name) => join(sub, name)));
  }
  return found;
}

/** How long a lock must stay, unchanged, to be offered as left behind. */
const LOCK_SETTLE_MS = 500;

/**
 * After a cancel, offer to remove the lock files the stopped git left.
 *
 * Measured on git 2.55: a cherry-pick sent SIGTERM between picks left `CHERRY_PICK_HEAD.lock`
 * (once in five) or `AUTO_MERGE.lock`, and every git in the repository then refused to run
 * ("Unable to create … .lock: File exists"). Only locks that were not there before the run
 * are offered, and they are removed only when the user says so: a lock another git process
 * holds is not this extension's to delete.
 *
 * The ref store (git 2.56) leaves its own, which the top-only listing never
 * offered. A ref update killed by SIGKILL (which the executor sends the group `TERM_GRACE_MS`
 * after SIGTERM) left `reftable/tables.list.lock` in 40 of 47 kills and a compaction's
 * `reftable/<table>.ref.lock` in 1; on the files backend `refs/heads/<name>.lock` in 6 of 8, and
 * once in 17 on SIGTERM alone. SIGTERM alone left nothing on reftable (0 of 61), but a git that
 * had not run within the grace (stopped, then TERM and KILL) left `tables.list.lock` in 54 of 59.
 * The release gate's sha256Reftable half met one after IT-NTF-012's cancel: an empty
 * `reftable/tables.list.lock`, and every later `git reset` refused, "cannot lock references".
 */
export async function offerToRemoveLeftLocks(
  gitDir: string,
  before: readonly string[],
  /** The moment a lock must outlast; a test hands in what happens meanwhile instead of the clock. */
  settle: () => Promise<unknown> = () => new Promise((resolve) => setTimeout(resolve, LOCK_SETTLE_MS)),
): Promise<void> {
  const found = (await lockFiles(gitDir)).filter((name) => !before.includes(name));
  if (found.length === 0) return;
  const statsOf = async (names: readonly string[]) =>
    new Map(await Promise.all(names.map(async (name) => [name, await stat(join(gitDir, name)).catch(() => undefined)] as const)));
  // Another git's ref update holds its lock for milliseconds, and the listing can catch it.
  // Only a lock still there, unchanged, a moment later was left behind; a killed git's lock does not go away.
  const first = await statsOf(found);
  await settle();
  const offered = await statsOf(found);
  const left = found.filter((name) => {
    const then = first.get(name);
    const now = offered.get(name);
    return then && now && now.ino === then.ino && now.mtimeMs === then.mtimeMs && now.size === then.size;
  });
  if (left.length === 0) return;
  const remove = vscode.l10n.t('Remove Lock Files');
  const picked = await safeWindow.showWarningMessage(
    vscode.l10n.t('The cancelled git left {0} behind, and git will refuse to run in this repository until it is gone. Remove it if no other git is running here.', left.join(', ')),
    remove,
  );
  if (picked !== remove) return;
  // At the click, a git still running in this repository, or a lock that is not the file
  // offered, may be another git's, so it stays and the user is told why.
  // A git this window runs meanwhile (a status refresh) ends in well under the wait.
  // Three seconds by the clock, not fifteen sleeps: on a loaded machine each read of /proc took seconds.
  const until = Date.now() + 3000;
  let running = await gitsRunningIn(gitDir);
  while (running.length > 0 && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    running = await gitsRunningIn(gitDir);
  }
  const kept: string[] = [];
  for (const name of left) {
    const now = await stat(join(gitDir, name)).catch(() => undefined);
    const then = offered.get(name);
    if (!now) continue;
    if (running.length > 0) kept.push(vscode.l10n.t('Kept {0}: git is still running in this repository (process {1}). Remove it once that git has finished.', name, running.join(', ')));
    else if (!then || now.ino !== then.ino || now.mtimeMs !== then.mtimeMs || now.size !== then.size) kept.push(vscode.l10n.t('Kept {0}: it changed after it was offered, so another git may be using it now.', name));
    else await rm(join(gitDir, name), { force: true });
  }
  for (const text of kept) void safeWindow.showWarningMessage(text);
}

/**
 * The process ids of the gits whose working directory is in this repository: its worktree, or the
 * git directory itself.
 *
 * ponytail: Linux only (read from /proc), and by working directory only, so a git started
 * elsewhere with `-C`, `GIT_DIR` or `--git-dir`, one in another worktree of the same repository
 * (or, for a linked worktree's own git directory, one in that worktree), and one in another
 * container or under another user are not seen. Elsewhere it sees none, and the changed-lock check
 * is the only guard. Upgrade: ask the OS who has the lock open (`fuser`), unmeasured.
 */
async function gitsRunningIn(given: string): Promise<number[]> {
  if (process.platform !== 'linux') return [];
  const gitDir = resolve(given);
  const top = basename(gitDir) === '.git' ? dirname(gitDir) : gitDir;
  // 128 processes at a time. One after the other, 3,000 processes under load took 1 to 2 s (100 ms at once).
  // Not all at once: a read refused for want of a file handle would hide a git, and the lock would go.
  const entries = (await readdir('/proc').catch(() => [] as string[])).filter((entry) => /^\d+$/.test(entry) && Number(entry) !== process.pid);
  const found: number[] = [];
  for (let start = 0; start < entries.length; start += 128) found.push(...(await Promise.all(entries.slice(start, start + 128).map(async (entry) => {
    try {
      if ((await readFile(`/proc/${entry}/comm`, 'utf8')).trim() !== 'git') return [];
      const cwd = await readlink(`/proc/${entry}/cwd`);
      return isWithin(top, cwd) || isWithin(gitDir, cwd) ? [Number(entry)] : [];
    } catch {
      // Gone meanwhile, or another user's.
      return [];
    }
  }))).flat());
  return found;
}

/**
 * REQ-GIT-054: the repository's comment marker as the installed git reads it: `core.commentChar`
 * and, from git 2.45, `core.commentString`, the last one set winning; `#` when neither is. Null when
 * `git --version` did not parse and the two readings differ (`commentMarkerFor`).
 */
export async function commentMarker(git: GitExecutor, cwd: string): Promise<string | null> {
  const [config, version] = await Promise.all([
    git.text([...COMMENT_QUERY], { cwd }),
    git.text(['--version'], { cwd }),
  ]);
  return commentMarkerFor(config, parseVersion(version));
}

/**
 * `hash` is on the current branch, by `git merge-base --is-ancestor`. Anything but exit 0 is no: 1 is not an
 * ancestor, and an error (no such commit, an unborn HEAD) cannot show that it is, so it is refused too.
 */
export async function onCurrentBranch(git: GitExecutor, repository: { root: string }, hash: string): Promise<boolean> {
  return (await git.run(onHeadArgs(hash), { cwd: repository.root })).exitCode === 0;
}
