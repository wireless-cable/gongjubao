/**
 * Fetching, and the settings that shape it (REQ-SYN-001, REQ-SYN-002, REQ-SYN-003).
 *
 * Pure: this builds argument vectors and answers policy questions. Spawning, progress and
 * cancellation are the adapter's, and the argument vector is the part worth testing —
 * a fetch that quietly writes the working tree, or one that prompts for a password in the
 * background, is a defect nobody sees until it happens.
 */

import { remoteBranchOf } from '../branches/manage';

interface FetchRequest {
  /**
   * The remote to fetch. There is no `--all`: every remote is fetched one at a time by the caller,
   * because `fetch --all` re-spawns `fetch <name>` without `--end-of-options`.
   */
  remote?: string;
  prune?: boolean;
}

/**
 * `git fetch` for one request (REQ-SYN-001).
 *
 * Nothing here can touch the working tree: `fetch` updates remote-tracking refs and
 * nothing else, which is the requirement's acceptance and the reason it is safe to run in
 * the background without asking.
 *
 * `--end-of-options` because a remote name is a repository-supplied string and a remote
 * called `--upload-pack=…` is a command, not a name.
 *
 * Which tags come is git's to decide (no `fetchTags` setting): no `--tags` or `--no-tags`, so
 * `remote.<name>.tagOpt` applies (measured on git 2.56: `--no-tags` there fetched none, `--tags` every one).
 * Which local tags a fetch deletes is git's to decide too: no `--prune-tags` and no
 * `--no-prune-tags`, so `fetch.pruneTags` / `remote.<name>.pruneTags` apply. Without them git deletes no local tag,
 * also with `--prune` or `fetch.prune` (measured on git 2.56; IT-SYN-002); with them, a local tag
 * the remote lacks is deleted, as by the user's own `git fetch`.
 */
export function fetchArgs(request: FetchRequest = {}): string[] {
  const args = ['fetch', '--progress'];
  if (request.prune) args.push('--prune');

  if (request.remote) args.push('--end-of-options', request.remote);
  return args;
}

/** The bounds an auto-fetch interval is clamped to. */
export const MIN_INTERVAL_SECONDS = 60;
export const MAX_INTERVAL_SECONDS = 24 * 60 * 60;

/**
 * REQ-SYN-002: the interval, kept sane; `null` is off.
 *
 * 0 is off (there is no separate `autoFetch.enabled`), and so is a negative
 * value, which the manifest's `minimum: 0` already flags. A one-second interval is a way to be
 * rate-limited by a host and to keep a laptop awake, so the rest is clamped rather than refused,
 * because a setting that silently does nothing is worse than one that does something close.
 */
export function autoFetchIntervalSeconds(configured: number): number | null {
  if (configured <= 0) return null;
  if (!Number.isFinite(configured)) return MIN_INTERVAL_SECONDS;
  return Math.min(MAX_INTERVAL_SECONDS, Math.max(MIN_INTERVAL_SECONDS, Math.floor(configured)));
}

/**
 * How long one automatic fetch may run before it is cancelled.
 *
 * The automatic fetch is a mutating command, so it holds its repository's queue
 * (REQ-GIT-024), and it runs under a window progress with no Cancel button. A transport that
 * accepts the connection and then says nothing — measured with an `ssh` that never answers —
 * held it for ever: every commit, stage and checkout in that repository waited behind it.
 * Ten minutes is generous for a fetch nobody asked for; a user who wants a long one runs
 * Fetch, which has its own Cancel.
 */
export const AUTO_FETCH_DEADLINE_MS = 10 * 60 * 1000;

interface AutoFetchContext {
  enabled: boolean;
  trusted: boolean;
  /** A repository with no remote has nothing to fetch from. */
  hasRemote: boolean;
}

/**
 * Whether a periodic fetch may run (REQ-SYN-002).
 *
 * Off unless asked for; never in an untrusted workspace, because a fetch runs the
 * repository's configured transport helpers and credential helpers; and never where there
 * is no remote, which would be a network command with nowhere to go.
 */
export function shouldAutoFetch(context: AutoFetchContext): boolean {
  return context.enabled && context.trusted && context.hasRemote;
}

/**
 * Why an automatic fetch was skipped, for the console.
 *
 * A background action that does nothing and says nothing is indistinguishable from one
 * that is broken.
 */
export function autoFetchSkipReason(context: AutoFetchContext): string | null {
  if (!context.enabled) return null;
  if (!context.trusted) return 'the workspace or the repository is not trusted';
  if (!context.hasRemote) return 'the repository has no remote';
  return null;
}

/**
 * REQ-SYN-001: the remote a plain Fetch reads — the one the current branch tracks.
 *
 * It took the first of `git remote`'s alphabetical list, so a repository with `aaa` and the
 * tracked `origin` fetched `aaa`. With no upstream, `origin`
 * when there is one, as git's own default is, and the first remote otherwise.
 */
export function fetchRemoteFor(upstream: string | null | undefined, remotes: readonly string[]): string | undefined {
  // The longest remote that names it (`remoteBranchOf`), not the first in `git remote`'s order.
  const tracked = upstream ? remoteBranchOf(upstream, remotes)?.remote : undefined;
  return tracked ?? (remotes.includes('origin') ? 'origin' : remotes[0]);
}
