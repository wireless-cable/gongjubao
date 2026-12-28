/**
 * Incoming commits: what each local branch's upstream has and the branch does not
 * (REQ-LOG-122), as of the last fetch.
 */

/**
 * Every local branch, its upstream and whether it is behind it, NUL-separated. The track field
 * (`[behind 3]`, measured on git 2.55) is what spares a `rev-list` per up-to-date branch.
 */
export const UPSTREAMS_ARGS = ['for-each-ref', '--format=%(refname)%00%(upstream)%00%(upstream:track)', 'refs/heads'];

/** At most this many incoming commits are marked per branch; past it they draw as ordinary. */
export const INCOMING_LIMIT = 1000;

export interface Tracking {
  readonly branch: string;
  readonly upstream: string;
  /** The upstream has commits the branch has not: only then is there anything to draw hollow. */
  readonly behind: boolean;
}

/**
 * The branches that have an upstream; one with none draws nothing extra. The upstream comes from the repository's own
 * fetch refspec, whose right side is any text (`--output=<file>`): one that is not a ref is no upstream.
 */
export function parseUpstreams(stdout: string): Tracking[] {
  return stdout.split('\n').flatMap((line) => {
    const [branch, upstream, track = ''] = line.split('\0');
    return branch && upstream?.startsWith('refs/') ? [{ branch, upstream, behind: track.includes('behind') }] : [];
  });
}

/** `<branch>..<upstream>`, spelled as two revisions after the terminator, so neither can be read as an option. */
export function incomingArgs(tracking: Tracking): string[] {
  return ['rev-list', `--max-count=${INCOMING_LIMIT}`, '--end-of-options', tracking.upstream, `^${tracking.branch}`, '--'];
}

/** The upstream as the row names it: `origin/main`, not `refs/remotes/origin/main`. */
export function upstreamName(upstream: string): string {
  return upstream.replace(/^refs\/remotes\//, '').replace(/^refs\/heads\//, '');
}

/**
 * The upstreams a branch-filtered Log adds to its revisions, so a filtered branch's incoming
 * commits are still drawn: the upstream of each local branch in the filter.
 */
export function upstreamsFor(filtered: readonly string[], tracking: readonly Tracking[]): string[] {
  return tracking.filter((each) => filtered.includes(each.branch)).map((each) => each.upstream)
    .filter((upstream) => !filtered.includes(upstream));
}
