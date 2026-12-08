/**
 * The Branches view (REQ-BRN-080…083, DESIGN.md §11.2 placement B).
 *
 * Pure: which refs go in which section, what a row says in words and in its description, what the
 * server's listing (`git ls-remote --heads`) says against the last fetch, what a selection sets as the
 * Log's branch filter, and the argument lists of the two new fetches. The tree is the adapter's.
 */

import { parseTrack, type BranchRef } from './popup';
import { message, type Message } from '../l10n/message';

/** REQ-BRN-080: local branches, the checked-out one first, then by name. */
export function localBranches(refs: readonly BranchRef[]): BranchRef[] {
  return refs.filter((ref) => ref.ref.startsWith('refs/heads/'))
    .sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
}

/**
 * REQ-BRN-080: one section per remote, its remote-tracking refs by name. `origin/HEAD` is git's pointer
 * to the remote's default branch, not a branch, so it is left out. The remote is matched by the full ref
 * (`refs/remotes/<remote>/`), longest name first, so remote `team/a` does not take `team`'s refs.
 */
export function remoteTrackingBranches(refs: readonly BranchRef[], remotes: readonly string[]): { remote: string; refs: BranchRef[] }[] {
  const byLength = [...remotes].sort((a, b) => b.length - a.length);
  const sections = new Map(remotes.map((remote) => [remote, [] as BranchRef[]]));
  for (const ref of refs) {
    const remote = byLength.find((each) => ref.ref.startsWith(`refs/remotes/${each}/`));
    if (remote === undefined || ref.ref === `refs/remotes/${remote}/HEAD`) continue;
    sections.get(remote)!.push(ref);
  }
  return remotes.map((remote) => ({ remote, refs: sections.get(remote)!.sort((a, b) => a.name.localeCompare(b.name)) }));
}

/** The branch's name on its remote: `feature/a` for `origin/feature/a`. */
export function branchOnRemote(ref: BranchRef, remote: string): string {
  return ref.ref.slice(`refs/remotes/${remote}/`.length);
}

/**
 * REQ-BRN-080: a local row's description, the Repositories row's words: the worktree that has it out
 * first, then `↓incoming ↑outgoing → upstream`, `upstream gone`, or `no upstream`.
 */
export function localDescription(ref: BranchRef, worktree: string | null): string {
  const tracking = parseTrack(ref.track, ref.upstream);
  const counts = [tracking.behind > 0 ? `↓${tracking.behind}` : '', tracking.ahead > 0 ? `↑${tracking.ahead}` : ''].filter(Boolean).join(' ');
  const upstream = tracking.untracked ? 'no upstream' : tracking.gone ? `→ ${ref.upstream} gone` : `→ ${ref.upstream}`;
  return [worktree ?? '', counts, upstream].filter(Boolean).join(' ');
}

/**
 * REQ-BRN-080: what the icon and colour of a local row show, in words, for a screen reader
 * (`accessibilityInformation.label`).
 */
export function localWords(ref: BranchRef, worktree: string | null): Message[] {
  const tracking = parseTrack(ref.track, ref.upstream);
  const words: Message[] = [message('{0}', ref.name)];
  if (ref.current) words.push(message('checked out here'));
  if (worktree !== null) words.push(message('checked out in worktree {0}', worktree));
  if (tracking.behind > 0) words.push(message('{0} incoming', tracking.behind));
  if (tracking.ahead > 0) words.push(message('{0} outgoing', tracking.ahead));
  if (tracking.gone) words.push(message('upstream gone'));
  else if (tracking.untracked) words.push(message('no upstream'));
  else words.push(message('tracks {0}', ref.upstream ?? ''));
  return words;
}

/** `fetched 12 min ago · 5`: when the remote-tracking refs were last fetched, and how many there are. */
export function fetchedDescription(at: Date | null, now: Date, count: number): Message {
  if (at === null) return message('never fetched · {0}', count);
  const minutes = Math.max(0, Math.floor((now.getTime() - at.getTime()) / 60_000));
  if (minutes < 1) return message('fetched just now · {0}', count);
  if (minutes < 60) return message('fetched {0} min ago · {1}', minutes, count);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return message('fetched {0} h ago · {1}', hours, count);
  return message('fetched {0} d ago · {1}', Math.floor(hours / 24), count);
}

// --- What the server has now (REQ-BRN-081) -----------------------------------------------------------

/** `git ls-remote --heads`: a network call, made only when the Remote section is opened or refreshed. */
export function lsRemoteArgs(remote: string): string[] {
  return ['ls-remote', '--heads', '--end-of-options', remote];
}

export interface ServerBranch { name: string; hash: string }

/** `<hash>\trefs/heads/<name>` per line. */
export function parseLsRemote(text: string): ServerBranch[] {
  const branches: ServerBranch[] = [];
  for (const line of text.split('\n')) {
    const [hash, ref] = line.trim().split('\t');
    if (!hash || !ref?.startsWith('refs/heads/')) continue;
    branches.push({ name: ref.slice('refs/heads/'.length), hash });
  }
  return branches.sort((a, b) => a.name.localeCompare(b.name));
}

/** A server branch against the last fetch: same, moved since, never fetched, or gone from the server. */
export type ServerState = 'same' | 'moved' | 'notFetched' | 'deleted';
export interface ServerRow { name: string; hash: string | null; state: ServerState }

/**
 * REQ-BRN-081: each branch on the server against its remote-tracking ref; a remote-tracking ref the server
 * no longer has is listed as *deleted*. `for-each-ref` gives short hashes and `ls-remote` full ones, so a
 * fetched branch is *same* when the full hash starts with the short one.
 */
export function compareWithFetched(server: readonly ServerBranch[], fetched: readonly BranchRef[], remote: string): ServerRow[] {
  const tracked = new Map(fetched.map((ref) => [branchOnRemote(ref, remote), ref.hash]));
  const rows: ServerRow[] = server.map(({ name, hash }) => {
    const known = tracked.get(name);
    const state: ServerState = known === undefined ? 'notFetched' : known !== '' && hash.startsWith(known) ? 'same' : 'moved';
    return { name, hash, state };
  });
  const onServer = new Set(server.map((branch) => branch.name));
  for (const name of tracked.keys()) if (!onServer.has(name)) rows.push({ name, hash: null, state: 'deleted' });
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** The words a server row's state is read out with, and shown as its description. */
export function serverStateWords(row: ServerRow): Message {
  switch (row.state) {
    case 'same': return message('same as fetched');
    case 'moved': return message('moved to {0}', (row.hash ?? '').slice(0, 8));
    case 'notFetched': return message('not fetched');
    case 'deleted': return message('deleted on the server');
  }
}

/**
 * REQ-BRN-083 Fetch This Branch, REQ-BRN-086 on several: each branch into its remote-tracking ref, one fetch per
 * remote. Forced, as git's own `remote.<r>.fetch` refspec is: a remote-tracking ref follows the server, and without
 * `+` a branch force-pushed there was refused for good (gifix). `+refs/heads/` leads it, so a name starting with
 * `-` or `+` stays a name.
 */
export function fetchBranchArgs(remote: string, branches: readonly string[]): string[] {
  return ['fetch', '--end-of-options', remote, ...branches.map((branch) => `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`)];
}

/** REQ-BRN-085: what the detached HEAD's `git-commit` row shows, in words. */
export function detachedWords(hash: string): Message {
  return message('detached HEAD at {0}, checked out here', hash);
}

/**
 * REQ-BRN-086: the rows a context-menu command acts on. VS Code passes the clicked row and the selection; the
 * selection counts only when the clicked row is in it (by `key`, the tree id), as in Explorer.
 */
export function actedOn<T>(row: T | undefined, selection: readonly T[] | undefined, key: (each: T) => string): T[] {
  const chosen = selection ?? [];
  if (row === undefined) return [...chosen];
  return chosen.some((each) => key(each) === key(row)) ? [...chosen] : [row];
}

// --- The selection drives the Log (REQ-BRN-082) ------------------------------------------------------

/** A row of the view as the Log filter and the commands read it. */
export type ListedBranch =
  | { kind: 'local'; ref: BranchRef }
  | { kind: 'remote'; remote: string; ref: BranchRef }
  | { kind: 'server'; remote: string; row: ServerRow };

/**
 * REQ-BRN-082: the selection, as the Log's branch filter (REQ-LOG-118's several values), replacing it.
 * Full refs; a server branch the fetch has (same, moved) filters by its remote-tracking ref; one never fetched has
 * nothing to show and sets nothing. `null` when nothing in the selection can be shown; `[]`, which clears the
 * filter, when the selection was emptied (Escape: otherwise the Log stays filtered on a selection no longer there).
 */
export function logFilterFor(selection: readonly ListedBranch[]): string[] | null {
  if (selection.length === 0) return [];
  // Full refs, as the Log's branch picker sets them: `origin/main` could be a local branch's name.
  const refs = selection.map(revisionOf).filter((ref): ref is string => ref !== null);
  return refs.length > 0 ? [...new Set(refs)] : null;
}

/** REQ-BRN-083 Copy Branch Name(s): one name per line, as each row names its branch. */
export function copiedNames(selection: readonly ListedBranch[]): string {
  return selection.map((each) => (each.kind === 'server' ? each.row.name : each.ref.name)).join('\n');
}

/**
 * REQ-BRN-087 Copy Branch Name: the name a Repositories row or a Log branch chip stands for.
 * A repository row names its checked-out branch (or the unborn one), nothing when detached; a chip names
 * itself as shown (`origin/main` for a remote one), a tag nothing.
 */
export function branchNameToCopy(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { state, name, kind } = value as { state?: { branch?: string | null; unbornBranch?: string | null; detached?: boolean }; name?: unknown; kind?: unknown };
  if (state) return state.detached ? undefined : state.branch ?? state.unbornBranch ?? undefined;
  return typeof name === 'string' && name !== '' && kind !== 'tag' ? name : undefined;
}

/** The revision a row stands for when it is compared: its ref, or the server branch's fetched copy. */
export function revisionOf(each: ListedBranch): string | null {
  if (each.kind !== 'server') return each.ref.ref;
  return each.row.state === 'same' || each.row.state === 'moved' ? `refs/remotes/${each.remote}/${each.row.name}` : null;
}
