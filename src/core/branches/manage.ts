/**
 * Tags, remotes, worktrees, and operating on every root (REQ-BRN-040…041, 050…051,
 * 060…063, 070).
 *
 * Pure. Every format parsed here was captured from git 2.55 first — the shapes are in the
 * tests beside the code that reads them.
 */

import { keptRef } from '../repository/kept-refs';
import { message, type Message } from '../l10n/message';
import { codeSpan } from '../markdown';

import { valueRows } from '../git/delimited';
import { notOptions } from '../git/invocation';
import { redact } from '../git/redact';
import { isWithin, normalisePath, rootWithSlashes, withoutEndSlashes } from '../workspace/paths';
import { atLeast, type GitVersion } from '../git/version';

// --- Tags (REQ-BRN-040, REQ-BRN-041) ---------------------------------------------------

interface TagRequest {
  name: string;
  /** Defaults to HEAD when absent. */
  commit?: string;
  /** A message makes it annotated; the specification says so for the dialog, and so does git. */
  message?: string;
  force?: boolean;
}

/**
 * `git tag` for one request (REQ-BRN-040).
 *
 * The message is what decides annotated or lightweight — that is git's rule and the reference implementation
 * states it in the dialog ("If the message is not empty, an annotated tag is created"),
 * so there is no separate switch to get out of step with it.
 */
export function createTagArgs(request: TagRequest): string[] {
  const args = ['tag'];
  if (request.force) args.push('--force');
  if (request.message !== undefined && request.message.trim() !== '') {
    args.push('--annotate', '--message', request.message);
  }
  args.push('--end-of-options', request.name);
  if (request.commit) args.push(request.commit);
  return args;
}

export function deleteTagArgs(name: string): string[] {
  return ['tag', '--delete', '--end-of-options', name];
}

/** REQ-BRN-041: deleting on a remote is a separate act with its own confirmation. Only while the tag is `expected` there, the local one. */
export function deleteRemoteTagArgs(remote: string, name: string, expected: string): string[] {
  return ['push', `--force-with-lease=refs/tags/${name}:${expected}`, '--delete', '--end-of-options', remote, `refs/tags/${name}`];
}

export function pushTagArgs(remote: string, name: string): string[] {
  return ['push', '--end-of-options', remote, `refs/tags/${name}`];
}

/** What a delete on the remote says when git refused it because the ref is not at the expected commit there. */
export const remoteBranchMoved = (target: RemoteBranch): Message =>
  message('{0} was not deleted: it is not at the commit that this repository knows. Somebody else can have pushed to it after your last fetch. Fetch first, then delete it again.', `${target.remote}/${target.branch}`);
export const remoteTagMoved = (remote: string, name: string): Message =>
  message('{0} was not deleted on {1}: the tag there is not the same as your tag. Fetch the tag first, then delete it again.', name, remote);

/** Replace the remote's tag, only while it is still `expected` there (never a plain `--force`). */
export function replaceTagArgs(remote: string, name: string, expected: string): string[] {
  return ['push', `--force-with-lease=refs/tags/${name}:${expected}`, '--end-of-options', remote, `refs/tags/${name}`];
}

// --- Deleting a remote branch (REQ-BRN-033) --------------------------------------------

/** A remote-tracking name split into the two halves git's own deletion needs. */
interface RemoteBranch {
  remote: string;
  branch: string;
}

/**
 * Split `origin/feature/x` into its remote and its branch.
 *
 * **By the known remote names, longest first, not by the first slash.** A branch may contain
 * slashes and so may a remote — `origin/feature/x` is `origin` + `feature/x`, and a remote
 * actually named `origin/mirror` would make the first-slash answer wrong without anything
 * saying so. The remotes are asked for rather than guessed at.
 */
export function remoteBranchOf(name: string, remotes: readonly string[]): RemoteBranch | null {
  const ordered = [...remotes].sort((a, b) => b.length - a.length);
  for (const remote of ordered) {
    if (name.startsWith(`${remote}/`) && name.length > remote.length + 1) {
      return { remote, branch: name.slice(remote.length + 1) };
    }
  }
  return null;
}

/**
 * REQ-BRN-033: git's own deletion, which takes the remote-tracking ref with it.
 *
 * Measured on git 2.55 against a bare remote: `git push origin --delete topic` prints
 * `- [deleted] topic`, and `git branch -r` no longer lists `origin/topic` **immediately
 * afterwards**. No prune is needed and none is issued — a second command here would be one
 * more chance to fail after the destructive half had already succeeded.
 *
 * `refs/heads/<branch>` rather than the bare name: fully qualified, so nothing on either
 * side has to guess whether a ref named like a tag is one: a bare `rel-1.0` deleted the remote's tag of that name.
 *
 * `expected`: the commit that the question was about. Git deletes the branch only while it is there, so what somebody else pushed
 * meanwhile stays. With '', for a commit that is not known, git deletes no branch that is there.
 */
export function deleteRemoteBranchArgs(target: RemoteBranch, expected: string): string[] {
  return ['push', `--force-with-lease=refs/heads/${target.branch}:${expected}`, '--delete', '--end-of-options', target.remote, `refs/heads/${target.branch}`];
}

/**
 * Whether this is the remote's default branch, which MUST be refused before the network.
 *
 * `headTarget` is what `refs/remotes/<remote>/HEAD` resolves to — `refs/remotes/origin/main`
 * in the measurement. A server refuses the deletion anyway:
 * *"remote: error: refusing to delete the current branch: refs/heads/main"* followed by
 * `! [remote rejected] main (deletion of the current branch prohibited)`. Refusing here is
 * what turns that into a sentence, and it costs nothing to check.
 */
export function isRemoteDefaultBranch(target: RemoteBranch, headTarget: string | null): boolean {
  return headTarget !== null
    && headTarget.trim() === `refs/remotes/${target.remote}/${target.branch}`;
}

/**
 * The remote's own ref that `tracking` (a `refs/remotes/...` ref)
 * is fetched from, by inverting `remote.<name>.fetch` (`fetch`, one refspec per line, in git's order):
 * `origin/team/foo` under `+refs/heads/*:refs/remotes/origin/team/*` is the remote's `refs/heads/foo`,
 * where splitting the name gave `team/foo`. Only a branch (`refs/heads/`) counts; negative refspecs
 * are skipped; null when nothing maps it.
 */
export function remoteRefFor(tracking: string, fetch: string): string | null {
  for (const line of fetch.split('\n')) {
    const spec = line.trim().replace(/^\+/, '');
    const colon = spec.indexOf(':');
    if (spec.startsWith('^') || colon < 0) continue;
    const [source, destination] = [spec.slice(0, colon), spec.slice(colon + 1)];
    const star = destination.indexOf('*');
    let mapped: string | null = null;
    if (star < 0) {
      if (destination === tracking) mapped = source;
    } else {
      const [before, after] = [destination.slice(0, star), destination.slice(star + 1)];
      if (source.includes('*') && tracking.length > before.length + after.length && tracking.startsWith(before) && tracking.endsWith(after)) {
        mapped = source.replace('*', tracking.slice(before.length, tracking.length - after.length));
      }
    }
    if (mapped !== null && mapped.startsWith('refs/heads/') && !mapped.includes('*')) return mapped;
  }
  return null;
}

export function remoteHeadArgs(remote: string): string[] {
  return ['symbolic-ref', '--quiet', '--end-of-options', `refs/remotes/${remote}/HEAD`];
}

/** Said when `refs/remotes/<remote>/HEAD` is not recorded, so the default branch was not checked. */
export function noRemoteHeadDetail(remote: string): Message {
  return message('{0} has no recorded default branch here, so it was not checked whether this is it.'
    + ' git remote set-head {0} --auto records it.', remote);
}

/** REQ-BRN-033: refused by name, before the network call. */
export function remoteDefaultRefusal(target: RemoteBranch): Message {
  return message('{0} is what {1}/HEAD points at, so {1} will not delete it.'
    + ' Point the remote\'s default branch somewhere else first.', target.branch, target.remote);
}

/**
 * REQ-BRN-033's confirmation, in REQ-BRN-041's shape.
 *
 * It names **both** halves and says what cannot be undone, because unlike a local delete
 * there is no REQ-BRN-031 restore behind this one. `orphaned` is the local branches that
 * track it: measured — `git push origin --delete topic` leaves a local `topic2` in place,
 * reading `[origin/topic: gone]`, so the sentence says so rather than the user discovering
 * it later.
 */
export function remoteDeletePrompt(target: RemoteBranch, orphaned: readonly string[]): { title: Message; text: Message } {
  const title = message('Delete {0} on {1}?', target.branch, target.remote);
  const text = message('Everyone who has fetched it keeps their copy,'
    + ' and everyone who has not will never see it. There is no restore for this one.');
  if (orphaned.length === 0) return { title, text };
  return { title, text: message('{0}\n\n{1} {1,choice,1#branch|2#branches} here will be left tracking a'
    + ' branch that is gone: {2}', text, orphaned.length, [...orphaned]) };
}

/** REQ-BRN-033's confirmation for several remote branches, each with the local branches it leaves behind. */
export function remoteDeleteManyPrompt(
  targets: readonly { target: RemoteBranch; orphaned: readonly string[] }[],
): { title: Message; text: Message; detail: Message[] } {
  return {
    title: message('Delete {0} branches on their remotes?', targets.length),
    text: message('Everyone who has fetched them keeps their copy,'
      + ' and everyone who has not will never see them. There is no restore for these.'),
    detail: targets.map(({ target, orphaned }) => (orphaned.length === 0
      ? message('{0}/{1}', target.remote, target.branch)
      : message('{0}/{1} — leaves {2} tracking a branch that is gone', target.remote, target.branch, [...orphaned]))),
  };
}

/** The local branches whose upstream is this remote branch, from `for-each-ref` records. */
export function orphanedBy(
  target: RemoteBranch,
  locals: ReadonlyArray<{ name: string; upstream: string | null }>,
): string[] {
  const upstream = `${target.remote}/${target.branch}`;
  return locals.filter((local) => local.upstream === upstream).map((local) => local.name);
}

export function tagListArgs(): string[] {
  return [
    'for-each-ref',
    // `%00` rather than `-z`: `git for-each-ref` has no `-z` and rejects it with exit 129.
    // See `core/branches/popup.ts` for the measurement.
    '--format=%(refname:short)%00%(objecttype)%00%(contents:subject)%00',
    'refs/tags',
  ];
}

interface TagRef {
  name: string;
  annotated: boolean;
  /** The annotation's subject. Empty for a lightweight tag — see below. */
  message: string;
}

/**
 * Read the tag listing, `tagListArgs`' output split at NUL.
 *
 * `%(contents:subject)` on a **lightweight** tag returns the *commit's* subject, because a
 * lightweight tag has no contents of its own and git falls through to the object it points
 * at. Measured on git 2.55: `v2|commit|base`, where `base` is the commit message. Showing
 * that as if it were the tag's message would be a confident lie, so it is dropped unless
 * the object is a tag.
 */
export function parseTags(values: readonly string[]): TagRef[] {
  return valueRows(values, 3, ([name, type = '']) => name !== '' && /^(?:tag|commit|tree|blob)$/.test(type))
    .map(([name = '', type, subject = '']) => ({ name, annotated: type === 'tag', message: type === 'tag' ? subject.trim() : '' }));
}

// --- Remotes (REQ-BRN-050, REQ-BRN-051) ------------------------------------------------

interface Remote {
  name: string;
  fetchUrl: string;
  /** Where pushes go, which git allows to differ from where fetches come from. */
  pushUrl: string;
}

/**
 * A remote's row in Manage Remotes: the URLs with any password masked (`redact`), so a screen
 * share shows none; the push URL only when it differs. The edit box shows the real value.
 */
export function remotePickItem(remote: Remote): { label: string; description: string; detail?: string } {
  const item: { label: string; description: string; detail?: string } = { label: remote.name, description: redact(remote.fetchUrl) };
  if (remote.pushUrl !== remote.fetchUrl) item.detail = `pushes to ${redact(remote.pushUrl)}`;
  return item;
}

/** Read `git remote -v`: `origin<TAB>../rem.git (fetch)`, then the same for push. */
export function parseRemotes(text: string): Remote[] {
  const byName = new Map<string, Remote>();
  for (const line of text.split('\n')) {
    const match = /^(\S+)\s+(.*?)\s+\((fetch|push)\)$/.exec(line.trim());
    if (!match) continue;
    const [, name, url, kind] = match as unknown as [string, string, string, 'fetch' | 'push'];
    const existing = byName.get(name) ?? { name, fetchUrl: '', pushUrl: '' };
    if (kind === 'fetch') existing.fetchUrl = url;
    else existing.pushUrl = url;
    byName.set(name, existing);
  }
  return [...byName.values()];
}

export function addRemoteArgs(name: string, url: string): string[] {
  return ['remote', 'add', '--end-of-options', ...notOptions(name), url];
}

export function renameRemoteArgs(from: string, to: string): string[] {
  return ['remote', 'rename', ...notOptions(from, to)];
}

export function setRemoteUrlArgs(name: string, url: string, push = false): string[] {
  return push
    ? ['remote', 'set-url', '--push', '--end-of-options', name, url]
    : ['remote', 'set-url', '--end-of-options', name, url];
}

export function removeRemoteArgs(name: string): string[] {
  return ['remote', 'remove', ...notOptions(name)];
}

/** REQ-BRN-051: what pruning would remove, listed before anything is removed. */
export function pruneDryRunArgs(remote: string): string[] {
  return ['remote', 'prune', '--dry-run', '--end-of-options', remote];
}

export function pruneArgs(remote: string): string[] {
  return ['remote', 'prune', '--end-of-options', remote];
}

/**
 * The refs a prune would remove.
 *
 * Measured on git 2.55, on **stdout**, not stderr:
 *
 *     Pruning origin
 *     URL: ../rem.git
 *      * [would prune] origin/doomed
 */
export function parsePruneDryRun(stdout: string): string[] {
  return stdout
    .split('\n')
    .map((line) => /\[would prune\]\s+(\S+)/.exec(line.trim()))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => match[1] as string);
}

// --- Worktrees (REQ-BRN-060…063) -------------------------------------------------------

export interface Worktree {
  path: string;
  /** The branch it holds, or null when it is detached. */
  branch: string | null;
  head: string;
  locked: boolean;
  /** Why it is locked, when its lock says so; `initializing` while git has not finished the checkout. */
  lockReason?: string;
  /** Why git considers it prunable, when it does. */
  prunable: string | null;
}

/** `worktree list -z`: NUL-terminated fields, so a path keeps a newline or a trailing space (git 2.36 release notes). */
export const WORKTREE_LIST_Z_SINCE = { major: 2, minor: 36 } as const;

/**
 * The listing `parseWorktrees` reads, `-z` where git has it. Below 2.36 a path holding a newline reads as two
 * lines, so a worktree folder can name a second, made-up record; git offers nothing better there.
 */
export function worktreeListArgs(version: GitVersion | null = null): string[] {
  return atLeast(version, WORKTREE_LIST_Z_SINCE) ? ['worktree', 'list', '--porcelain', '-z'] : ['worktree', 'list', '--porcelain'];
}

/**
 * Read `git worktree list --porcelain`.
 *
 * Either form of `worktreeListArgs`: with `-z` each field ends in NUL and a record in a second NUL, and a field is
 * taken whole (measured on git 2.56: a path holding a newline or ending in a space stays one path). Without it,
 * records are blank-line separated. Measured on git 2.55, including the two states
 * REQ-BRN-060 asks for:
 *
 *     worktree /w/wt-gone
 *     HEAD 0b52f58…
 *     detached
 *     prunable gitdir file points to non-existent location
 *
 *     worktree /w/wt-x
 *     HEAD 0b52f58…
 *     branch refs/heads/feature/x
 *     locked
 */
export function parseWorktrees(porcelain: string): Worktree[] {
  const worktrees: Worktree[] = [];
  let current: Worktree | null = null;

  const flush = (): void => {
    if (current) worktrees.push(current);
    current = null;
  };

  const fields = porcelain.includes('\0') ? porcelain.split('\0') : porcelain.split('\n').map((line) => line.replace(/\r$/, ''));
  for (const line of fields) {
    if (line === '') {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      current = { path: line.slice('worktree '.length), branch: null, head: '', locked: false, prunable: null };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('HEAD ')) current.head = line.slice('HEAD '.length);
    else if (line.startsWith('branch refs/heads/')) current.branch = line.slice('branch refs/heads/'.length);
    else if (line === 'locked') current.locked = true;
    else if (line.startsWith('locked ')) {
      current.locked = true;
      current.lockReason = line.slice('locked '.length).trim();
    }
    else if (line.startsWith('prunable')) current.prunable = line.slice('prunable'.length).trim() || 'prunable';
  }
  flush();
  return worktrees;
}

export function removeWorktreeArgs(path: string, force = false, locked = false): string[] {
  // Git takes a locked one only with two.
  return ['worktree', 'remove', ...(locked ? ['--force', '--force'] : force ? ['--force'] : []), '--end-of-options', path];
}

/**
 * What deleting or pruning a worktree loses that git does not refuse over: its ignored files, which `worktree remove` deletes without a word (modified
 * and untracked ones make it refuse), and a detached HEAD on a commit no branch or tag contains,
 * whose only record, the worktree's own reflog, goes with it. `status` is
 * `git status --porcelain -z --ignored=matching --untracked-files=all` run in the worktree (git refuses `--ignored` with `--untracked-files=no`, measured).
 */
export function worktreeLosses(
  status: string, unreachableHead: string | null, keptAs?: string, nested: readonly NestedRepository[] = [],
): (Message | string)[] {
  // deletenest: a nested repository is named as one, with its changes, never as an ignored file.
  const repositories = new Set(nested.map((repository) => repository.path));
  const ignored = status.split('\0').filter((record) => record.startsWith('!! ')).map((record) => record.slice(3))
    .filter((path) => !repositories.has(path));
  const lines: (Message | string)[] = nested.map(nestedLine);
  if (nested.length > 0) lines.push(message('They are deleted with the worktree; a nested worktree is first removed in its own repository, where its branch stays.'));
  for (const repository of nested) {
    if (repository.unreachable && repository.kept) lines.push(nestedKeptLine(repository.path, repository.unreachable, repository.kept));
  }
  if (unreachableHead) {
    lines.push(keptAs
      ? message('Commit {0} is on no branch or tag. It is kept as {1}, so `git branch <name> {0}` brings it back.', unreachableHead.slice(0, 12), keptAs)
      : message('Commit {0} is on no branch or tag and is lost with the worktree.', unreachableHead.slice(0, 12)));
  }
  if (ignored.length > 0) {
    // The paths are the repository's own names, listed as they are.
    lines.push(message('{0,choice,1#1 ignored file is|2#{0} ignored files are} deleted:', ignored.length), ...ignored.slice(0, 10), ...(ignored.length > 10 ? ['…'] : []));
  }
  return lines;
}

/**
 * deletenest: a repository inside a worktree that `git worktree remove` would take with it. Verified on git 2.56:
 * an ignored folder is deleted whole, a nested repository's uncommitted work and its commits included, and the
 * status reports it as one ignored entry; an untracked one makes git refuse; a submodule makes it refuse unless
 * forced. `path` is relative to the worktree, with a trailing slash as status writes a directory.
 */
export type NestedRepository = {
  readonly path: string;
  /** A linked worktree of another repository, a repository of its own (a clone), or a submodule. */
  readonly kind: 'worktree' | 'clone' | 'submodule';
  /** `git status --porcelain` records in it. */
  readonly changes: number;
  /** Commits on no remote (any ref but the stash); a worktree's commits stay in its own repository, so 0. */
  readonly unpushed: number;
  /** Stashes, which a forced delete takes with a submodule or a repository of its own. */
  readonly stashes?: number;
  /** git could not read its changes, commits or stashes, so what it would lose is unknown. */
  readonly unreadable?: boolean;
  /** Where its `.git` file points: the repository it was read through (the third check of fe4c13d4, G). */
  readonly gitdir?: string;
  /** A worktree's own repository. */
  readonly owner?: string;
  /** A detached worktree's HEAD that no branch or tag of its repository contains. */
  readonly unreachable?: string;
  /** The ref that keeps `unreachable` in the worktree's own repository. */
  readonly kept?: string;
  /** A worktree's ignored files, by their path in it: git deletes them with it and says nothing. */
  readonly ignored?: readonly string[];
  /** Its HEAD, its status and the files that are in no commit: another value when one of them changed. */
  readonly state?: string;
};

/** Commits on no remote, counted on every ref but the stash (which `stashes` counts), HEAD included. */
export const unpushedArgs = ['rev-list', '--count', '--exclude=refs/stash', '--all', '--not', '--remotes'];

/** What a nested `.git` is: `gitdir` is a `.git` file's resolved target, null for a directory. */
export function nestedKind(gitdir: string | null, gitlink: boolean): NestedRepository['kind'] {
  if (gitlink) return 'submodule';
  return gitdir !== null && /\/worktrees\/[^/]+\/?$/.test(gitdir) ? 'worktree' : 'clone';
}

/** The directories a status names whole (ignored, or untracked and so a repository git would not descend into). */
export function nestedCandidates(status: string): string[] {
  return status.split('\0').filter((record) => /^(!!|\?\?) .*\/$/.test(record)).map((record) => record.slice(3));
}

export function nestedLine(repository: NestedRepository): Message {
  if (repository.kind === 'worktree' && repository.unreadable) {
    return message('{0} is a worktree that could not be read, so what it would lose is unknown.', repository.path);
  }
  if (repository.kind === 'worktree') {
    return message('{0} is a worktree of the repository at {1} with {2,choice,0#no changes|1#1 change|2#{2} changes}.',
      repository.path, repository.owner ?? '?', repository.changes);
  }
  if (repository.unreadable) {
    return message(repository.kind === 'submodule'
      ? '{0} is a submodule that could not be read, so what it would lose is unknown.'
      : '{0} is a repository that could not be read, so what it would lose is unknown.', repository.path);
  }
  const line = message(repository.kind === 'submodule'
    ? '{0} is a submodule with {1,choice,0#no changes|1#1 change|2#{1} changes} and {2,choice,0#no commits|1#1 commit|2#{2} commits} on no remote.'
    : '{0} is a repository with {1,choice,0#no changes|1#1 change|2#{1} changes} and {2,choice,0#no commits|1#1 commit|2#{2} commits} on no remote.',
  repository.path, repository.changes, repository.unpushed);
  const stashes = repository.stashes ?? 0;
  return stashes > 0 ? message('{0} It holds {1,choice,1#1 stash|2#{1} stashes}.', line, stashes) : line;
}

/**
 * A submodule repository under a worktree record with work that Prune or Delete would delete with the record;
 * `null` counts: git could not read it, so its work is unknown.
 */
export function lossySubmoduleLine(name: string, store: string, unpushed: number | null, stashes: number | null): Message {
  if (unpushed === null || stashes === null) return message('submodule {0} could not be read, so what it would lose is unknown, in {1}', name, store);
  return message('submodule {0}: {1,choice,0#no commits|1#1 commit|2#{1} commits} on no remote and {2,choice,0#no stashes|1#1 stash|2#{2} stashes}, in {3}',
    name, unpushed, stashes, store);
}

/** A nested worktree's commit on no branch or tag, kept in its own repository. */
export function nestedKeptLine(path: string, sha: string, kept: string): Message {
  return message('Commit {0} in {1} is on no branch or tag. It is kept as {2} in its repository, so `git branch <name> {0}` there brings it back.',
    sha.slice(0, 12), path, kept);
}

/**
 * The nested repositories that stop a delete. A worktree with changes: git refuses to remove it in its own
 * repository, and removing the outer one would delete them. A submodule with changes or commits on no remote:
 * git removes a worktree holding a submodule only with `--force`, which would delete them. And with a submodule
 * present (so `--force`), a repository of its own with changes too: never `--force` over a repository's work.
 */
export function nestedRefusal(nested: readonly NestedRepository[]): NestedRepository[] {
  const lossy = (repository: NestedRepository) => repository.unreadable === true || repository.changes > 0 || repository.unpushed > 0 || (repository.stashes ?? 0) > 0;
  const forced = nested.some((repository) => repository.kind === 'submodule');
  return nested.filter((repository) => repository.kind === 'worktree' ? repository.unreadable === true || repository.changes > 0
    : repository.kind === 'submodule' || forced ? lossy(repository) : false);
}

/**
 * The ref that keeps a detached worktree's commit reachable when the
 * worktree is deleted or its record pruned, named by the time and the commit (so it can
 * be let go after 30 days; see `core/repository/kept-refs`).
 */
export function keptWorktreeRef(kind: 'removed' | 'pruned', sha: string, now: number): string {
  return keptRef(kind, now, sha);
}

export function pruneWorktreesArgs(dryRun = false): string[] {
  return dryRun ? ['worktree', 'prune', '--dry-run', '--verbose'] : ['worktree', 'prune'];
}

/**
 * REQ-BRN-062: the worktree this window has open is never deleted.
 *
 * Refused rather than attempted. Git itself refuses to remove the *main* worktree but will
 * happily remove a linked one you are standing in, which leaves the editor holding a
 * directory that no longer exists — a state with no good way back.
 */
export function worktreeRemovalProblem(worktree: Worktree, currentRoot: string): Message | null {
  const normalise = (path: string): string => withoutEndSlashes(path);
  if (normalise(worktree.path) === normalise(currentRoot)) {
    return message('This is the worktree this window has open. Close it, or open another'
      + ' folder, and then delete it.');
  }
  // Git, or a fill of its submodules, holds one with this reason until it is done. One that stays held was never finished.
  if (worktree.locked && worktree.lockReason !== 'initializing') {
    return message('{0} is locked. Unlock it first if you are sure it is no longer in use.',
      worktree.path);
  }
  return null;
}

// --- Every root at once (REQ-BRN-070) --------------------------------------------------

interface RootBranch {
  label: string;
  branch: string | null;
}

/** Whether the roots are on the same branch, which is what makes one action safe. */
export function rootsDiverged(roots: readonly RootBranch[]): boolean {
  const named = roots.map((root) => root.branch);
  return new Set(named).size > 1;
}

/** The specification's verified warning, with the roots named so the user can see which is which. */
export function divergenceWarning(roots: readonly RootBranch[]): Message {
  // Each root is a message of its own, so "detached" reaches the reader translated while
  // the label and the branch name — both git data — do not.
  const listed = roots.map((root) => (root.branch === null
    ? message('{0}: detached', root.label)
    : message('{0}: {1}', root.label, root.branch)));
  return message('Branches have diverged. The root projects are on different branches — {0}.'
    + ' Acting on all of them at once would do different things in each.', listed);
}

/** One repository's worktrees, as the Worktrees view lists them (REQ-BRN-060). */
export interface WorktreeGroup {
  readonly root: string;
  readonly label: string;
  readonly worktrees: readonly Worktree[];
  /** The nested repositories each worktree carries, by its path (REQ-BRN-060's tooltip). */
  readonly carried?: ReadonlyMap<string, readonly NestedEntry[]>;
}

/**
 * The groups worth showing: one per set of worktrees.
 *
 * A main checkout and its linked worktree, both open, are two repositories with the same
 * `git worktree list`; git lists the main worktree first in both, so that path is the key.
 */
export function distinctWorktreeGroups(groups: readonly WorktreeGroup[]): WorktreeGroup[] {
  const seen = new Set<string>();
  return groups.filter((group) => {
    const key = group.worktrees[0]?.path ?? group.root;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// --- The Worktrees view with nested repositories (REQ-BRN-060) ---------------------------

/** A repository inside a top-level one: a submodule, or a plain repository in its folder. */
export interface NestedEntry {
  /** Its path inside the top-level repository's folder, `/`-separated. */
  readonly path: string;
  readonly kind: 'submodule' | 'plain';
}

/** A repository no other open one contains, and the nested ones inside it. */
export interface WorktreeTop {
  readonly root: string;
  readonly nested: readonly NestedEntry[];
}

/**
 * The repositories the Worktrees view lists: only those not inside another one's folder.
 * Every other repository is nested, filed under the top-level one it is in; neither it nor its worktrees,
 * hand-made ones included, get a row.
 */
export function worktreeTops(repositories: readonly { readonly root: string; readonly kind: string }[]): WorktreeTop[] {
  const inside = (root: string, outer: string) => root !== outer && isWithin(outer, root);
  const tops = repositories.filter((repository) => !repositories.some((other) => inside(repository.root, other.root)));
  return tops.map((top) => ({
    root: top.root,
    nested: repositories.filter((repository) => inside(repository.root, top.root)).map((repository) => ({
      path: normalisePath(rootWithSlashes(repository.root)).slice(normalisePath(rootWithSlashes(top.root)).length + 1),
      kind: repository.kind === 'submodule' ? 'submodule' as const : 'plain' as const,
    })),
  }));
}

/**
 * The worktrees Compare with Worktree… offers (REQ-DIF-124): every one except those at a path in `here` (the
 * repository the file is in, as the manager and the filesystem spell it). A bare repository's record has no `HEAD`
 * line and no files; a prunable one's folder is gone. `checkedOut` says whether a folder has a `.git` entry: a
 * submodule's main worktree is listed as its git directory (`.git/modules/<name>`, measured on git 2.56), which has
 * none. All three are left out.
 */
export function otherWorktrees(
  worktrees: readonly Worktree[], here: readonly string[], checkedOut: (path: string) => boolean,
): Worktree[] {
  const same = (a: string, b: string) => isWithin(a, b) && isWithin(b, a);
  return worktrees.filter((worktree) => worktree.head !== '' && worktree.prunable === null && checkedOut(worktree.path)
    && !here.some((path) => same(path, worktree.path)));
}

/** A row's description: the branch (or the short hash, detached), *this window*, and its state. */
export function worktreeDescription(worktree: Worktree, thisWindow: boolean): Message {
  const parts: Message[] = [worktree.branch !== null ? message('{0}', worktree.branch) : message('{0} detached', worktree.head.slice(0, 7))];
  if (thisWindow) parts.push(message('this window'));
  if (worktree.locked) parts.push(message('locked'));
  if (worktree.prunable !== null) parts.push(message('prunable — {0}', worktree.prunable));
  return parts.slice(1).reduce((all, part) => message('{0} · {1}', all, part), parts[0]!);
}

/** A row's tooltip, one Markdown paragraph per message: the full path, the branch, and the nested repositories it carries. */
export function worktreeTooltip(worktree: Worktree, nested: readonly NestedEntry[]): Message[] {
  const plain = nested.filter((each) => each.kind === 'plain').map((each) => each.path);
  const submodules = nested.filter((each) => each.kind === 'submodule').map((each) => each.path);
  const lines = [message('{0}', codeSpan(worktree.path)), worktree.branch !== null ? message('on {0}', codeSpan(worktree.branch)) : message('detached')];
  const carried = [
    ...(plain.length > 0 ? [message('{0} (nested {1,choice,1#repository|2#repositories})', plain.map(codeSpan), plain.length)] : []),
    ...(submodules.length > 0 ? [message('{0} ({1,choice,1#submodule|2#submodules})', submodules.map(codeSpan), submodules.length)] : []),
  ];
  carried.forEach((text, index) => lines.push(index === 0 ? message('with {0}', text) : message('and {0}', text)));
  return lines;
}
