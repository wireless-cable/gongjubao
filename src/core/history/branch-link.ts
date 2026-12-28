/**
 * A branch on its remote, and the page that creates its pull request (REQ-EDT-058). Pure: the links, the
 * remote and branch a ref stands for, and the remote URLs in a config file.
 *
 * The link shapes are each host's own branch and new-pull-request pages, as its UI links them. Checked on 2026-12-04
 * against nothing live (no network from the test machine): GitHub's `tree/<branch>` and `compare/<base>...<branch>`,
 * GitLab's `-/tree/` and `merge_requests/new?merge_request[source_branch]=`, Bitbucket Cloud's `branch/` and
 * `pull-requests/new?source=`, Bitbucket Server's `browse?at=` and `pull-requests?create&sourceBranch=`, Azure DevOps'
 * `?version=GB` and `pullrequestcreate?sourceRef=`, Gitea's `src/branch/` and `compare/<base>...<branch>` are unverified.
 */

import { bitbucketServerRepository, remoteLocation, type RemoteLocation } from './remote-url';

/** A branch name as a path: each segment escaped, the slashes kept. */
const asPath = (branch: string): string => branch.split('/').map(encodeURIComponent).join('/');

/** The branch's page on its host. */
export function branchUrl(location: RemoteLocation, branch: string): string {
  const base = `${location.origin}/${location.project}`;
  switch (location.host) {
    case 'github': return `${base}/tree/${asPath(branch)}`;
    case 'gitlab': return `${base}/-/tree/${asPath(branch)}`;
    case 'bitbucket': return `${base}/branch/${asPath(branch)}`;
    case 'bitbucketServer': return `${bitbucketServerRepository(location)}/browse?at=${encodeURIComponent(`refs/heads/${branch}`)}`;
    case 'azure': return `${base}?version=GB${encodeURIComponent(branch)}`;
    case 'gitea': return `${base}/src/branch/${asPath(branch)}`;
  }
}

/**
 * The page that creates a pull request from `branch`. `base`, the remote's default branch when known (GitHub and
 * Gitea compare against it; without it GitHub picks the default itself); the other hosts pick the target on the page.
 * A host shows its existing pull request for the branch on that page, or links to it (unverified, see above).
 */
export function newPullRequestUrl(location: RemoteLocation, branch: string, base: string | null): string {
  const root = `${location.origin}/${location.project}`;
  const range = base ? `${asPath(base)}...${asPath(branch)}` : asPath(branch);
  switch (location.host) {
    case 'github': return `${root}/compare/${range}?expand=1`;
    case 'gitlab': return `${root}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}`;
    case 'bitbucket': return `${root}/pull-requests/new?source=${encodeURIComponent(branch)}`;
    case 'bitbucketServer': return `${bitbucketServerRepository(location)}/pull-requests?create&sourceBranch=${encodeURIComponent(`refs/heads/${branch}`)}`;
    case 'azure': return `${root}/pullrequestcreate?sourceRef=${encodeURIComponent(branch)}`;
    case 'gitea': return `${root}/compare/${range}`;
  }
}

/** A remote-tracking name (`origin/feat/x`): its remote, the longest that fits, and the branch on it; else null. */
export function remoteBranchOf(name: string, remotes: readonly string[]): { remote: string; branch: string } | null {
  const remote = [...remotes].sort((a, b) => b.length - a.length).find((each) => name.startsWith(`${each}/`));
  return remote ? { remote, branch: name.slice(remote.length + 1) } : null;
}

/** A local branch's upstream, as git keeps it: the remote's name and the branch's ref on the remote. */
export function upstreamArgs(branch: string): string[] {
  return ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', '--end-of-options', `refs/heads/${branch}`];
}

/** `upstreamArgs`' answer, or null for no upstream (or one that is a local branch, `remotename` `.`). */
export function parseUpstream(output: string): { remote: string; branch: string } | null {
  const [remote = '', ref = ''] = (output.split('\n')[0] ?? '').split('\0');
  if (remote === '' || remote === '.' || !ref.startsWith('refs/heads/')) return null;
  return { remote, branch: ref.slice('refs/heads/'.length) };
}

/**
 * Each remote's `url` in a git config file (the first one a section names). `url.<base>.insteadOf` is not applied.
 * ponytail: the config file only, as `remotesInConfig` reads it on every refresh; an `include` or a rewritten URL reads
 * as written, so such a remote shows no item and Open Commit on Remote's click-time message is the fallback.
 */
export function remoteUrlsInConfig(config: string | null): Record<string, string> {
  const urls: Record<string, string> = {};
  let remote: string | null = null;
  for (const line of (config ?? '').split('\n')) {
    const section = /^\s*\[\s*([^\]\s"]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
    if (section) {
      remote = section[1]?.toLowerCase() === 'remote' ? section[2] ?? null : null;
      continue;
    }
    // The value is cut with `trim`: a pattern that looks for the spaces at its end reads a long run in it again and again.
    const url = remote !== null && urls[remote] === undefined ? /^\s*url\s*=/i.exec(line) : null;
    if (remote !== null && url) urls[remote] = line.slice(url[0].length).trim().replace(/^"(.*)"$/, '$1');
  }
  return urls;
}

/** Whether an upstream (`origin/feat`) is on a host whose pages are known, for the Repositories row's items. */
export function linkableUpstream(
  upstream: string | null, urls: Readonly<Record<string, string>>, hosts: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (!upstream) return false;
  const found = remoteBranchOf(upstream, Object.keys(urls));
  return found !== null && remoteLocation(urls[found.remote] ?? '', hosts) !== null;
}
