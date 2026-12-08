/**
 * Deleting a branch, undoing it, and finding what was lost (REQ-BRN-030…032).
 *
 * Pure. The theme is that nothing here is unrecoverable and the user is told how: a delete
 * names the commit it removed, a restore puts it back at that exact SHA, and the reflog
 * view exists because it is the most valuable recovery tool git has and the reference implementation does not
 * expose it at all.
 */

import { message, type Message } from '../l10n/message';

import { UNIT_SEPARATOR } from '../git/delimited';

/**
 * A branch as its ref, `HEAD` for `null` (detached): a bare name resolves to a tag of the same name first, and a
 * branch named `HEAD` is `refs/heads/HEAD`, never the detached HEAD.
 */
const branchRef = (name: string | null): string => (name === null ? 'HEAD' : `refs/heads/${name}`);

/**
 * What can hold a branch's commits: every branch, tag and remote-tracking branch, with what it points to. Symbolic
 * rows are dropped by `holdersOf`: a symbolic ref holds only what its target holds (a `refs/tags/symtag` pointing to the branch
 * would hide its commits). An annotated tag holds its commit.
 */
export function holdersArgs(): string[] {
  return ['for-each-ref', '--format=%(refname)%00%(symref)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)',
    'refs/heads/', 'refs/tags/', 'refs/remotes/'];
}

/** `holdersArgs`' output as `log --stdin` lines: `^<commit>` for each non-symbolic ref but the branch itself. */
export function holdersOf(output: string, branch: string): string {
  const lines: string[] = [];
  for (const line of output.split('\n')) {
    const [ref = '', symref = '', object = '', type = '', peeled = '', peeledType = ''] = line.split('\0');
    if (ref === '' || ref === `refs/heads/${branch}` || symref !== '') continue;
    const commit = type === 'commit' ? object : peeledType === 'commit' ? peeled : '';
    if (commit !== '') lines.push(`^${commit}`);
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/**
 * The commits deleting a branch makes unreachable: those of its tip that none of `holdersOf`'s commits
 * has, given on stdin. Not `HEAD`: a detached HEAD on them keeps them only until the next checkout. Full
 * hashes, so a second read compares exactly.
 */
export function lostCommitsArgs(sha: string): string[] {
  return ['log', '--format=%H%x1f%s', '-z', '--stdin', '--end-of-options', sha];
}

/** Every local branch with the branch it points to, when symbolic. */
export function symbolicHeadsArgs(): string[] {
  return ['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/heads/'];
}

/** `symbolicHeadsArgs`' output: branch name → the branch name it points to, for the symbolic ones only. */
export function symbolicHeads(output: string): Map<string, string> {
  const heads = new Map<string, string>();
  for (const line of output.split('\n')) {
    const [ref = '', target = ''] = line.split('\0');
    if (ref.startsWith('refs/heads/') && target.startsWith('refs/heads/')) heads.set(ref.slice('refs/heads/'.length), target.slice('refs/heads/'.length));
  }
  return heads;
}

/**
 * Where one branch points when it is symbolic, also when its target is gone: `for-each-ref` skips such a broken ref
 * (`warning: ignoring broken ref`). Exit 1, with no output, for a branch that is not symbolic.
 */
export function symbolicTargetArgs(branch: string): string[] {
  return ['symbolic-ref', '-q', `refs/heads/${branch}`];
}

/** The symbolic branches pointing to `branch`. */
export function aliasesOf(heads: ReadonlyMap<string, string>, branch: string): string[] {
  return [...heads].filter(([, target]) => target === branch).map(([alias]) => alias);
}

/** A symbolic branch is deleted as itself, never its target: `symbolic-ref --delete` refuses anything else. */
export function deleteSymbolicArgs(branch: string): string[] {
  return ['symbolic-ref', '--delete', `refs/heads/${branch}`];
}

/** Restore of a symbolic branch: the ref, pointing where it pointed. */
export function restoreSymbolicArgs(branch: string, target: string): string[] {
  return ['symbolic-ref', `refs/heads/${branch}`, `refs/heads/${target}`];
}

/**
 * Delete the branch only while it is still at `sha`, the commit the question named. `git branch -d` and `-D`
 * compare nothing, so a commit made while the question was open was deleted with it.
 */
export function deleteRefArgs(branch: string, sha: string): string[] {
  // `--no-deref`, or a branch that became symbolic since it was read deletes its target.
  return ['update-ref', '--no-deref', '-d', `refs/heads/${branch}`, sha];
}

/** This repository's own configuration, read before a delete to keep `branch.<name>.*` for Restore. */
export function localConfigArgs(): string[] {
  return ['config', '--local', '--null', '--list'];
}

/**
 * The `branch.<name>.<key>` entries of `localConfigArgs`'s output, in order (`key\nvalue\0` each). The name may hold
 * dots; the key after it does not.
 */
export function branchConfigOf(output: string, branch: string): [string, string][] {
  const prefix = `branch.${branch}.`;
  const entries: [string, string][] = [];
  for (const record of output.split('\0')) {
    const newline = record.indexOf('\n');
    const key = newline < 0 ? record : record.slice(0, newline);
    if (!key.startsWith(prefix) || key.length === prefix.length || key.slice(prefix.length).includes('.')) continue;
    // A key with no value (`rebase` alone) is git's true; written back as `rebase =` it would read as false.
    entries.push([key, newline < 0 ? 'true' : record.slice(newline + 1)]);
  }
  return entries;
}

/** What `git branch -d` removes with the ref: the `[branch "<name>"]` section. */
export function removeBranchSectionArgs(branch: string): string[] {
  return ['config', '--remove-section', `branch.${branch}`];
}

/** Restore All: one saved entry back. `--add`, since a key such as `merge` can repeat. */
export function restoreConfigArgs(key: string, value: string): string[] {
  return ['config', '--add', '--end-of-options', key, value];
}

/** One worktree's git directory, as far as which branch it holds: the files git itself reads to refuse a delete. */
export interface WorktreeState {
  /** `HEAD`: `ref: refs/heads/<name>`, or a hash when detached. */
  readonly head: string;
  /** `rebase-merge/head-name` or `rebase-apply/head-name`: the branch a rebase will update. */
  readonly rebasing: string;
  /** `BISECT_START`: the branch a bisect returns to, by name. */
  readonly bisecting: string;
  /** `rebase-merge/update-refs`: the branches `rebase --update-refs` will move (git 2.38 and later). */
  readonly updating?: string;
  /** The worktree's own folder, named in the refusal. */
  readonly path?: string;
}

/** The branches git would refuse to delete (checked out, being rebased or bisected), each with the worktree that holds it. */
export function heldBranches(worktrees: readonly WorktreeState[]): Map<string, string> {
  const held = new Map<string, string>();
  for (const { head, rebasing, bisecting, updating = '', path = '' } of worktrees) {
    const hold = (ref: string) => { if (!held.has(ref)) held.set(ref, path); };
    // Three lines per ref (the ref, then two hashes); only the ref lines name a branch.
    for (const line of updating.split('\n')) if (line.trim().startsWith('refs/heads/')) hold(line.trim());
    const symbolic = /^ref:\s*(refs\/heads\/.+)$/.exec(head.trim());
    if (symbolic) hold(symbolic[1]!);
    if (rebasing.trim().startsWith('refs/heads/')) hold(rebasing.trim());
    if (bisecting.trim() !== '' && !/^[0-9a-f]{40,64}$/.test(bisecting.trim())) hold(`refs/heads/${bisecting.trim()}`);
  }
  return held;
}

/**
 * A name `git branch` cannot make again, so Restore could not bring it back: one starting with `-`, or `HEAD`
 * (`git check-ref-format --branch` refuses both; every other ref name under `refs/heads/` it accepts).
 */
export function restorableName(branch: string): boolean {
  return branch !== '' && !branch.startsWith('-') && branch !== 'HEAD';
}

/** REQ-BRN-031: back to the exact SHA it was at, which is why the SHA is read first. */
export function restoreArgs(branch: string, sha: string): string[] {
  return ['branch', '--end-of-options', branch, sha];
}

/**
 * REQ-BRN-031: and the remote branch it tracked, when the user asks for that too. Fully
 * qualified: a bare `rel-1.0` deleted the remote's tag of that name.
 */
export function deleteRemoteArgs(remote: string, branch: string): string[] {
  return ['push', '--delete', '--end-of-options', remote, `refs/heads/${branch}`];
}

/**
 * The remote branch a local branch tracks, from `%(upstream:remotename)<TAB>%(upstream:remoteref)`:
 * git's own split, where `%(upstream:short)` split at the first `/` misreads a remote or a branch
 * with a slash. Null for none, for a local upstream (remote `.`), and for a ref that is not a branch.
 */
export function trackedBranchOf(line: string): { remote: string; branch: string } | null {
  const [remote = '', ref = ''] = line.trim().split('\t');
  if (remote === '' || remote === '.' || !ref.startsWith('refs/heads/') || ref.length === 'refs/heads/'.length) return null;
  return { remote, branch: ref.slice('refs/heads/'.length) };
}

interface DeleteOutcome {
  branch: string;
  sha: string;
  /** `origin/foo`, when the branch tracked one. */
  upstream: { remote: string; branch: string } | null;
  unmerged: boolean;
  /** The branch it pointed to, when it was a symbolic ref. */
  symbolic?: string;
}

/**
 * What to say after a delete, and what to offer (REQ-BRN-031).
 *
 * The SHA is in the message, not only in the Restore action: an action can be dismissed,
 * and the seven characters are what lets someone recover the branch by hand a week later.
 */
export function deleteNotification(outcome: DeleteOutcome): { message: Message; actions: string[] } {
  const actions = ['Restore'];
  if (outcome.upstream) actions.push('Delete Tracked Branch');
  return {
    message: outcome.symbolic
      ? (outcome.sha === ''
        ? message('Deleted {0}, a symbolic ref to {1}, which does not exist.', outcome.branch, outcome.symbolic)
        : message('Deleted {0}, a symbolic ref to {1}. {1} stays.', outcome.branch, outcome.symbolic))
      : message('Deleted {0}, which was at {1}.', outcome.branch, outcome.sha.slice(0, 7)),
    actions,
  };
}

/** REQ-BRN-030: what the confirmation says when the branch has commits nothing else has. */
export function unmergedConfirmation(branch: string, count: number): Message {
  // The pronoun follows the count.
  return message('{0} has {1} {1,choice,0#commits|1#commit|2#commits} that no other branch has.'
    + ' Deleting it makes {1,choice,0#them|1#it|2#them} unreachable. {1,choice,0#They stay|1#It stays|2#They stay} in the reflog'
    + ' for a while, and then {1,choice,0#they do|1#it does|2#they do} not.', branch, count);
}

/**
 * One question for several branches, every one listed and the unmerged ones marked with
 * what they would lose. `Delete Anyway` when any is unmerged, as REQ-BRN-030's single question says it.
 */
export function deleteManyConfirmation(
  branches: readonly {
    branch: string; sha: string; unmerged: boolean; lost: readonly { hash: string; subject: string }[]; symbolic?: string;
    /** The symbolic branches pointing to it, left dangling. */
    aliases?: readonly string[];
  }[],
): { message: Message; detail: Message[]; action: string } {
  const unmerged = branches.filter((each) => each.unmerged).length;
  const only = branches.length === 1 ? branches[0] : undefined;
  return {
    // Delete Merged and Gone Branches asks this for one branch too.
    message: only
      ? (only.unmerged ? unmergedConfirmation(only.branch, only.lost.length)
        : only.symbolic ? message('Delete {0}, a symbolic ref to {1}? Only the ref goes. {1} stays.', only.branch, only.symbolic)
          : message('Delete {0}?', only.branch))
      : unmerged === 0
      ? message('Delete {0} branches?', branches.length)
      : message('Delete {0} branches? {1} of them {1,choice,1#has|2#have} commits that no other branch has.'
        + ' Deleting them makes those commits unreachable. The commits stay in the reflog for a while, and then they do not.',
      branches.length, unmerged),
    // Each branch with the commit it is at, and an unmerged one with the commits
    // that become unreachable, ten of them named.
    detail: branches.flatMap((each) => [...(each.unmerged
      ? [
        // One branch: the question has the count already.
        only ? message('{0} at {1}, not merged', each.branch, each.sha.slice(0, 7))
          : message('{0} at {1} — not merged: {2} {2,choice,0#commits|1#commit|2#commits} no other branch has',
            each.branch, each.sha.slice(0, 7), each.lost.length),
        ...each.lost.slice(0, LOST_NAMED).map((commit) => message('    {0}  {1}', commit.hash, commit.subject)),
        ...(each.lost.length > LOST_NAMED ? [message('    and {0} more', each.lost.length - LOST_NAMED)] : []),
      ]
      : [each.symbolic ? message('{0}, a symbolic ref to {1}: only the ref goes', each.branch, each.symbolic)
        : message('{0} at {1}', each.branch, each.sha.slice(0, 7))]),
    // The symbolic branches pointing to it are left pointing nowhere: after a blank line, apart from the commits.
    ...(each.aliases && each.aliases.length > 0
      ? [message(''), message('{0} will point nowhere until you restore {1}', each.aliases.join(', '), each.branch)] : [])]),
    action: unmerged === 0 ? 'Delete' : 'Delete Anyway',
  };
}

const LOST_NAMED = 10;

/**
 * REQ-BRN-052: every local branch and the remotes' `HEAD` pointers, in one read. NUL between the
 * fields, which no ref name and no path can hold; a line per ref, which none can hold either.
 */
export function cleanupListArgs(): string[] {
  return ['for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(symref)%00%(upstream)%00%(upstream:track)%00%(worktreepath)%00%(HEAD)',
    'refs/heads/', 'refs/remotes/'];
}

/** REQ-BRN-052: the branches merged into `into`, by ref; `git branch -d` deletes exactly these when they track nothing. */
export function mergedProbeArgs(into: string | null): string[] {
  return ['branch', '--format=%(refname)', `--merged=${branchRef(into)}`];
}

export interface CleanupCandidate {
  readonly branch: string;
  readonly sha: string;
  /** Its upstream was deleted on the remote (`[gone]`). */
  readonly gone: boolean;
  /** Merged into the current branch (by `git branch --merged`). */
  readonly merged: boolean;
  /** Ticked in the pick: merged, its upstream gone or none, HEAD on a branch, and not a default branch's name. */
  readonly picked: boolean;
}

/** What `cleanupCandidates` needs besides git's two listings. */
export interface CleanupContext {
  /** HEAD is detached: merged into it is no safety. */
  readonly detached: boolean;
  /** `init.defaultBranch`, when set. */
  readonly defaultName?: string;
}

/**
 * REQ-BRN-052: the local branches worth offering for deletion, from `cleanupListArgs` and `mergedProbeArgs`: those
 * whose upstream is gone, and those merged into the current branch. Never the current branch, a branch another
 * worktree has checked out (git refuses those), or a branch that tracks a remote's default branch (the
 * `refs/remotes/<remote>/HEAD` target), which is merged into every branch made from it.
 */
export function cleanupCandidates(listing: string, merged: string, context: CleanupContext = { detached: false }): CleanupCandidate[] {
  // Names a default branch commonly has, never ticked; no name is assumed to be the default (REQ-GIT-054).
  const isDefaultName = (branch: string) => /^(?:main|master)$/.test(branch) || branch === context.defaultName;
  const rows = listing.split('\n').filter((line) => line !== '').map((line) => line.split('\0'));
  const defaults = new Set(rows.filter(([ref = '']) => ref.startsWith('refs/remotes/') && ref.endsWith('/HEAD')).map((row) => row[2] ?? ''));
  const mergedRefs = new Set(merged.split('\n').map((line) => line.trim()));
  const candidates: CleanupCandidate[] = [];
  for (const [ref = '', sha = '', symref = '', upstream = '', track = '', worktree = '', head = ''] of rows) {
    // Never a symbolic branch: deleting one is no clean-up, and git's own tools disagree on what it deletes.
    if (!ref.startsWith('refs/heads/') || symref !== '' || head.trim() === '*' || worktree !== '' || (upstream !== '' && defaults.has(upstream))) continue;
    const branch = ref.slice('refs/heads/'.length);
    if (!restorableName(branch)) continue;
    const gone = track === '[gone]';
    const isMerged = mergedRefs.has(ref);
    // Never ticked for the user: a live upstream (git's own `-d` checks it, and it may hold work), a
    // detached HEAD, or a name that is a default branch's where no remote HEAD said so.
    const picked = isMerged && (upstream === '' || gone) && !context.detached && !isDefaultName(branch);
    if (gone || isMerged) candidates.push({ branch, sha, gone, merged: isMerged, picked });
  }
  return candidates;
}

/** REQ-BRN-052: what a candidate's row in the pick says. */
export function cleanupDetail(candidate: CleanupCandidate, into: string | null): Message {
  // With HEAD detached, say so: "merged into HEAD" read as merged into a branch.
  if (into === null) {
    if (candidate.gone && candidate.merged) return message('upstream gone, merged into the detached HEAD, not into a branch');
    if (candidate.gone) return message('upstream gone, not merged into the detached HEAD: its own commits become unreachable');
    return message('merged into the detached HEAD, not into a branch');
  }
  if (candidate.gone && candidate.merged) return message('upstream gone, merged into {0}', into);
  if (candidate.gone) return message('upstream gone, not merged into {0}: its own commits become unreachable', into);
  return message('merged into {0}', into);
}

/** REQ-BRN-031's offer for several branches, one Restore for the lot and every SHA in the message. */
export function deleteManyNotification(deleted: readonly { branch: string; sha: string; symbolic?: string }[]): { message: Message; actions: string[] } {
  return {
    // A symbolic ref is listed as `alias → target` (git data, REQ-A11Y-022), and the sentence says what the arrow is.
    message: message(deleted.some((each) => each.symbolic)
      ? 'Deleted {0} {0,choice,1#branch|2#branches}: {1}. An arrow marks a symbolic ref and the branch it points to. Only the ref is gone.'
      : 'Deleted {0} {0,choice,1#branch|2#branches}: {1}.', deleted.length, deleted.map((each) => (each.symbolic
      ? `${each.branch} → ${each.symbolic}` : `${each.branch} (at ${each.sha.slice(0, 7)})`)).join(', ')),
    actions: ['Restore All'],
  };
}

// --- Reflog recovery (REQ-BRN-032) -----------------------------------------------------

interface ReflogEntry {
  /** `HEAD@{3}`. */
  selector: string;
  hash: string;
  /** `checkout: moving from main to feature/x`, `reset: moving to HEAD~3`. */
  message: string;
  at: Date | null;
}

export const REFLOG_FIELD = UNIT_SEPARATOR;

/**
 * `git reflog` for the recovery view.
 *
 * `%gd` under `--date=iso-strict` yields `HEAD@{2026-09-02T16:36:28+02:00}` — the entry's
 * own timestamp, inside the selector. That indirection is deliberate and was arrived at by
 * measurement, not preference:
 *
 * - `%gI` does not exist. Git 2.55 prints it literally, so a naive format silently ships
 *   the four characters `%gI` where a date should be.
 * - `%cI` exists but is the *commit's* committer date, which for a `reset` entry is the
 *   date of the commit reset **to**, not when the reset happened. Wrong fact, right shape
 *   — the worst kind of wrong.
 *
 * The ordinal selector a user recognises, `HEAD@{3}`, is the row's index: reflog output is
 * ordered newest first, so the index *is* the ordinal.
 *
 * Full hashes rather than abbreviated: the point of this view is creating a branch at an
 * entry, and an abbreviation that was unique when it was written may not be later.
 */
export function reflogArgs(limit = 200): string[] {
  return [
    'reflog',
    '--date=iso-strict',
    '--format=%gd' + REFLOG_FIELD + '%H' + REFLOG_FIELD + '%gs',
    '-z',
    `-n${limit}`,
  ];
}

/**
 * The timestamp out of `HEAD@{2026-09-02T16:36:28+02:00}`, when there is one.
 *
 * The shape is checked before `Date` sees it, because `new Date('0')` is not an error —
 * it is the first of January 2000. An ordinal selector like `HEAD@{0}` would otherwise
 * come back as a confident, wrong timestamp, which is worse than none.
 */
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

function dateFromSelector(selector: string): Date | null {
  const inside = /@\{(.+)\}$/.exec(selector.trim());
  if (!inside || !ISO_TIMESTAMP.test(inside[1] as string)) return null;
  const at = new Date(inside[1] as string);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function parseReflog(records: readonly string[], ref = 'HEAD'): ReflogEntry[] {
  const entries: ReflogEntry[] = [];
  for (const record of records) {
    if (record === '') continue;
    const [selector, hash, message] = record.split(REFLOG_FIELD);
    if (selector === undefined || hash === undefined) continue;
    entries.push({
      // The ordinal the user recognises, from the position; the date form is unstable as
      // soon as another entry is written.
      selector: `${ref}@{${entries.length}}`,
      hash: hash.trim(),
      message: (message ?? '').trim(),
      at: dateFromSelector(selector),
    });
  }
  return entries;
}

/**
 * The entries worth offering as recovery points (REQ-BRN-032).
 *
 * A reflog is mostly checkouts, which recover nothing anyone lost. What people come here
 * for is the commit that was at the tip before a reset, a rebase or an amend — so those
 * are listed first, and everything else is still there below.
 */
export function recoveryPoints(entries: readonly ReflogEntry[]): ReflogEntry[] {
  const interesting = /^(reset|rebase|commit \(amend\)|merge|revert|cherry-pick|branch: Reset)/;
  return [
    ...entries.filter((entry) => interesting.test(entry.message)),
    ...entries.filter((entry) => !interesting.test(entry.message)),
  ];
}

/** One row of the recovery view. */
export function describeReflogEntry(entry: ReflogEntry): string {
  const when = entry.at === null ? '' : ` — ${entry.at.toISOString().replace(/[.]\d+Z$/, 'Z')}`;
  return `${entry.hash.slice(0, 7)}  ${entry.message}${when}`;
}
