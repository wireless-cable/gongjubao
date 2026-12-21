/**
 * Stash: the commands, the list, and the confirmations (REQ-SHV-001…007).
 *
 * Every argument list here was executed against git 2.55 before it was written down, because
 * the stash options are the kind that look interchangeable and are not — `--keep-index` and
 * `--index` sound like the same idea and belong to different commands at different times.
 */

import { message, type Message } from '../l10n/message';

export interface StashEntry {
  /** `stash@{0}`, which is what every other stash command takes: a position, valid when listed. */
  readonly ref: string;
  /**
   * The stash's commit, its identity: a position moves
   * when anything stashes, so a Pop or Drop chosen from a list is resolved to its position again,
   * by this, just before it runs (`refOfStash`).
   */
  readonly sha: string;
  /** The message, without git's `On <branch>: ` prefix. */
  readonly message: string;
  /** The branch the stash was made on, or `null` for `(no branch)`. */
  readonly branch: string | null;
  /** ISO-8601, as `%aI` writes it. */
  readonly date: string;
}

/**
 * The unit separator, written as an escape.
 *
 * A stash message may contain anything a commit message may, newlines included, so every
 * printable separator is already spoken for. Written as an escape rather than typed, because
 * a literal control byte in source is what `check:encoding` exists to reject — this project
 * has produced eight of them, three in this session alone.
 */
const UNIT = '\u001f';

/**
 * REQ-SHV-003: the list carries message, branch and date.
 *
 * Three measured decisions in one argument list.
 *
 * **`-z`**, so records are separated by NUL rather than by newline. A newline separator is
 * the same defect this project met in WP-4.1's ref snapshot: it works until a field contains
 * one, and then every record after the first is garbage.
 *
 * **`%B` rather than `%gs`.** Measured: `%gs` collapses a multi-line stash message to one
 * line — `first line second line` — while `%B` keeps it. The user typed the newlines; showing
 * them a message that quietly lost them is worse than showing one line of it.
 *
 * **The message goes last.** There is no format placeholder for "the branch this stash was
 * taken on" — git puts it inside the subject as `On <branch>: <message>`, measured — so the
 * message is arbitrary user text, and putting it in the final field means a stray separator
 * inside it can only split itself rather than shifting every field after it.
 */
export function stashListArgs(): string[] {
  return ['stash', 'list', '-z', '--format=%gd%x1f%H%x1f%aI%x1f%B'];
}

/** NUL, the record separator `-z` uses. Written as an escape, never typed. */
const RECORD = '\u0000';

export function parseStashList(stdout: string): StashEntry[] {
  const entries: StashEntry[] = [];
  for (const record of stdout.split(RECORD)) {
    if (record.trim() === '') continue;
    // Split at most three times: everything after the third separator is the message, which may
    // contain anything at all.
    const first = record.indexOf(UNIT);
    const second = record.indexOf(UNIT, first + 1);
    const third = record.indexOf(UNIT, second + 1);
    if (first < 0 || second < 0 || third < 0) continue;
    const ref = record.slice(0, first);
    const sha = record.slice(first + 1, second);
    const date = record.slice(second + 1, third);
    const subject = record.slice(third + 1);
    if (ref === '' || sha === '') continue;
    entries.push({ ref, sha, date, ...splitSubject(subject.replace(/\n+$/, '')) });
  }
  return entries;
}

/**
 * `On main: my work` → branch `main`, message `my work`.
 *
 * A stash taken with a detached HEAD reads `On (no branch): …`, which is a state and not a
 * branch name — reported as `null` rather than as a branch literally called `(no branch)`.
 * Split only at the first `: `, since the prefix is git's and the rest is the user's.
 */
function splitSubject(subject: string): { branch: string | null; message: string } {
  const match = /^(?:On|WIP on) ([^:]+): ([\s\S]*)$/.exec(subject);
  if (!match) return { branch: null, message: subject };
  const branch = match[1] as string;
  return { branch: branch === '(no branch)' ? null : branch, message: match[2] as string };
}

/** Where the stash `sha` is in the list now, or null when it is no longer there. */
export function refOfStash(entries: readonly StashEntry[], sha: string): string | null {
  return entries.find((entry) => entry.sha === sha)?.ref ?? null;
}

/**
 * REQ-SHV-001: create a stash, with an optional message and the keep-index option.
 *
 * The specification's `Keep index` is git's `--keep-index`: *"If this checkbox is selected, all changes
 * already added to the index are left intact"*. Measured — after
 * `git stash push --keep-index`, `git status` reported `M  f.txt` and the working tree matched
 * the index, so the staged change really is still there.
 */
export function stashPushArgs(options: {
  message?: string;
  keepIndex?: boolean;
  includeUntracked?: boolean;
}): string[] {
  const args = ['stash', 'push'];
  if (options.keepIndex) args.push('--keep-index');
  if (options.includeUntracked) args.push('--include-untracked');
  // `-m` last, so a message beginning with `-` follows a flag that expects a value rather
  // than sitting where git would look for another option.
  if (options.message !== undefined && options.message !== '') args.push('-m', options.message);
  return args;
}

/** REQ-SHV-002: a message nobody has to type. */
export function silentMessage(branch: string | null, when: Date): string {
  const stamp = when.toISOString().slice(0, 16).replace('T', ' ');
  return branch === null ? `Stashed at ${stamp}` : `${branch}: stashed at ${stamp}`;
}

/**
 * REQ-SHV-004's controls, each mapped to what git actually does.
 *
 * `Reinstate index` is `--index`, and it belongs to `apply`/`pop` — not to be confused with
 * `--keep-index`, which belongs to `push`. Measured: `git stash apply --index` restored both
 * sides, reported by `git status` as `MM`.
 */
export function stashApplyArgs(
  ref: string,
  options: { pop?: boolean; reinstateIndex?: boolean },
): string[] {
  const args = ['stash', options.pop ? 'pop' : 'apply'];
  if (options.reinstateIndex) args.push('--index');
  return [...args, '--end-of-options', ref];
}

/**
 * REQ-SHV-004: *"If non-empty name is entered, the stash is checked out as a new branch"*.
 *
 * Measured: `git stash branch <name>` creates the branch at the stash's base commit, applies
 * the stash with its index restored, and **drops the stash** — so the caller must not drop it
 * again, and must not offer Pop alongside it as though the two combined.
 */
export function stashBranchArgs(name: string, ref: string): string[] {
  return ['stash', 'branch', '--end-of-options', name, ref];
}

export function stashDropArgs(ref: string): string[] {
  return ['stash', 'drop', '--end-of-options', ref];
}

export function stashClearArgs(): string[] {
  return ['stash', 'clear'];
}

/**
 * REQ-SHV-005's confirmations, in the words the actions are labelled with (Drop, Clear; the reference implementation says
 * Remove) and in DESIGN.md §9.2's shape: the question names the entry, the detail its subject and the
 * consequence, the button the action. Every Drop of an
 * entry asks this, the stash list's and the kept-stash messages' alike.
 */
export function dropConfirmation(name: string): Message {
  return message('Drop Stash {0}?', name);
}
/** The stash's own message is the user's text, quoted rather than translated. */
export function dropDetail(subject: string): Message {
  return message('"{0}". Its changes are kept nowhere else.', subject);
}
export const DROP_BUTTON = message('Drop Stash');
/** Clear in Drop's shape: the question, then the count and the consequence. */
export const CLEAR_TITLE = message('Clear All Stashes?');
export function clearDetail(count: number): Message {
  return message('{0} {0,choice,1#stash|2#stashes}. This cannot be undone.', count);
}
export const CLEAR_BUTTON = message('Clear All Stashes');

/**
 * REQ-SHV-006: a conflicting pop must not drop the stash, and must say so.
 *
 * Measured, and git already behaves correctly: a conflicting `git stash pop` exits 1 and
 * leaves the entry in `git stash list`. The requirement is therefore about *us* — not
 * dropping it ourselves afterwards, and telling the user it survived, because a failed pop
 * looks exactly like a lost stash from the outside.
 */
export function keptAfterConflict(ref: string): Message {
  return message('Applying {0} conflicted, so the stash was kept. Resolve the conflicts,'
    + ' then drop it when you are done.', ref);
}

/** The tracked part of the working tree and the index, as a dirty probe and `popStash` read it. */
export function trackedStatusArgs(): string[] {
  return ['status', '--porcelain', '-z', '--untracked-files=no'];
}

/**
 * The dirty probe of what git runs as a rebase (Drop, Modify, Interactive Rebase, the Rebase dialog), read with
 * `--ignore-submodules=none` and judged by `rebaseDirt`.
 */
export const REBASE_STATUS_ARGS: readonly string[] = ['status', '--porcelain=v2', '-z', '--untracked-files=no', '--ignore-submodules=none'];
/** Whether `submodule.recurse` is on, as git reads it (`true`, or null when unset or off). */
export const SUBMODULE_RECURSE_ARGS: readonly string[] = ['config', '--bool', '--get', 'submodule.recurse'];

/**
 * What a rebase's start would trip over, from `REBASE_STATUS_ARGS` (null, unreadable, is dirty). Measured (git
 * 2.25-2.56): git's own clean-tree check leaves a submodule out, and
 * a submodule's own changes or its pointer moved and not staged rebase untouched, so they are not `dirty`. But a
 * **staged** pointer (or a staged removal) and a submodule replaced by a file (a typechange) pass git's check and then
 * stop the rebase at its first pick, or abort it half way; `stash push` makes no entry for a staged pointer. So those
 * are `pointers`, which the callers refuse before anything starts. `recurse` (`submodule.recurse=true`): git
 * 2.25-2.29 then delete a dirty submodule's files when the rebase goes back before its addition, so nothing of a
 * submodule is left out.
 */
export function rebaseDirt(status: string | null, recurse: boolean): { dirty: boolean; pointers: string[] } {
  if (status === null) return { dirty: true, pointers: [] };
  let dirty = false;
  const pointers: string[] = [];
  const fields = status.split('\0');
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index] as string;
    const kind = field[0];
    if (kind !== '1' && kind !== '2' && kind !== 'u') continue;
    const parts = field.split(' ');
    const [xy = '', sub = ''] = [parts[1], parts[2]];
    // `1 XY sub mH mI mW hH hI path`, `2 … Xscore path` then the old path as its own field, `u … h3 path`.
    const path = parts.slice(kind === '1' ? 8 : kind === '2' ? 9 : 10).join(' ');
    if (kind === '2') index++;
    if (!sub.startsWith('S')) dirty = true;
    else if (xy[0] !== '.' || xy.includes('T') || kind === 'u') pointers.push(path);
    else if (recurse) dirty = true;
  }
  return { dirty: dirty || pointers.length > 0, pointers };
}

/** Whether a `trackedStatusArgs` status lists an unmerged entry (a rename's old path is its own field). */
export function unmerged(status: string): boolean {
  const fields = status.split('\0');
  for (let index = 0; index < fields.length; index++) {
    const code = (fields[index] as string).slice(0, 2);
    if (/^(DD|AU|UD|UA|DU|AA|UU)$/.test(code)) return true;
    if (code[0] === 'R' || code[0] === 'C') index++;
  }
  return false;
}

/**
 * What a pop (`untracked`) or the fallback's apply (`both`) that stopped at an
 * untracked file of the entry in the way left. git 2.44 and later put the tracked changes back first; 2.25-2.29 stop
 * before them, leaving the entry the only copy; 2.29 and 2.44 both exit 1 (measured). So the tracked status read
 * before and after decides: unchanged, or unreadable, is `nothing`, which is never said as restored; an unmerged entry
 * after it is `undefined`, a conflict.
 */
export function keptInTheWay(before: string | null, after: string | null, restored: 'untracked' | 'both'): 'untracked' | 'both' | 'nothing' | undefined {
  // A tracked file left unmerged is a conflict, whatever else was in the way: no `kept`,
  // so the caller says it as one (no Drop Stash; Smart Pull and Checkout note the conflict's source).
  if (after !== null && unmerged(after)) return undefined;
  return before !== null && after !== null && before !== after ? restored : 'nothing';
}

/** REQ-SHV-007's verified setting labels. */
export type StashDiffBase = 'local' | 'parent';

/**
 * What a stash is compared against (REQ-SHV-007).
 *
 * `parent` is `<ref>^`, the commit the stash was taken on top of. `local` compares the stash
 * against the working tree, which is what `git stash show` does by default.
 */
export function stashDiffArgs(ref: string, base: StashDiffBase): string[] {
  return base === 'parent'
    ? ['diff', '--end-of-options', `${ref}^`, ref]
    : ['diff', '--end-of-options', ref];
}

export const UNSTASH_TITLE = 'Unstash Changes';
export const unstashTitleFor = (root: string): Message =>
  message('Unstash Changes in {0}', root);
