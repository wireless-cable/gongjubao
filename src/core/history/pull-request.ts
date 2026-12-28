/**
 * The pull request a commit came from (REQ-EDT-057).
 *
 * Offline first, from git: the commit's own message, then the message of the merge commit that brought it into the
 * remote's default branch. Each host's own message forms only, so a GitHub-shaped subject in a GitLab repository
 * links nothing. Then, only with a token the user set for that origin, the host's API (`apiRequest`). Nothing here
 * guesses: a message without a known form, or an answer without a valid number, is "not found".
 */

import { bitbucketServerRepository, type Host, type RemoteLocation } from './remote-url';
import { isFullOid } from '../git/object-id';
import { redactUrls } from '../git/redact';
import { shownText } from '../l10n/shown';
import { NOT_DRAWN_IN_TEXT } from '../review/quote';

/**
 * Where a repository's pages are: `remoteLocation` in `remote-url.ts` (the configured server first, then the
 * public hostnames). Its `project` segments come from `parseRemote` already escaped, so nothing here escapes them again.
 */
export type PullRequestLocation = RemoteLocation;

/** A pull request's page on its host. `number` is a validated positive integer (`validNumber`). */
export function pullRequestUrl(location: PullRequestLocation, number: number): string {
  const base = `${location.origin}/${location.project}`;
  switch (location.host) {
    case 'github': return `${base}/pull/${number}`;
    case 'gitlab': return `${base}/-/merge_requests/${number}`;
    case 'bitbucket': return `${base}/pull-requests/${number}`;
    case 'bitbucketServer': return `${bitbucketServerRepository(location)}/pull-requests/${number}`;
    case 'azure': return `${base}/pullrequest/${number}`;
    case 'gitea': return `${base}/pulls/${number}`;
  }
}

/** A pull request number as a host or a message gives it: a positive safe integer, or `null`. */
export function validNumber(value: unknown): number | null {
  const number = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : null;
}

/**
 * Each host's merge forms, on the subject (first line): what the host writes into its merge commit. Bitbucket
 * Server's "Pull request #12: Title" is the default subject of newer servers; "Merge pull request #12 in PROJ/repo
 * from …" that of older ones. Bitbucket Cloud, Bitbucket Server and Azure DevOps write the same subject on a squash.
 */
const MERGE_FORMS: Readonly<Record<Host, readonly RegExp[]>> = {
  github: [/^Merge pull request #(\d+) from \S/],
  gitea: [/^Merge pull request '.*' \(#(\d+)\) from \S/],
  gitlab: [],
  bitbucket: [/^Merged in \S+ \(pull request #(\d+)\)/],
  bitbucketServer: [/^Merge pull request #(\d+) in \S+ from \S/, /^Pull request #(\d+): /],
  azure: [/^Merged PR (\d+): /],
};

/** GitHub's and Gitea's squash form, "Title": on any commit, so read only when no merge brought it. */
const SQUASH_FORM = /\(#(\d+)\)\s*$/;

/**
 * GitLab's merge commit body line: `See merge request group/project!12`. GitLab writes it last, after the description
 * it copies, so the last such line is GitLab's own.
 */
const GITLAB_LINE = /^See merge request (\S+)!(\d+)\s*$/gm;

/**
 * The pull request number a commit message names, in the detected host's forms only, or `null`. `merge` reads only
 * the merge forms, for a merge commit; otherwise the squash form counts too.
 *
 * GitLab's line names the project; a different project (an upstream, seen from a fork) is not this repository's
 * merge request, so it is not read.
 */
export function pullRequestNumber(location: PullRequestLocation, message: string, merge = false): number | null {
  if (location.host === 'gitlab') {
    const line = [...message.matchAll(GITLAB_LINE)].at(-1);
    return line && line[1]!.toLowerCase() === location.project.toLowerCase() ? validNumber(line[2]) : null;
  }
  const subject = message.split('\n', 1)[0] ?? '';
  const squash = !merge && (location.host === 'github' || location.host === 'gitea') ? [SQUASH_FORM] : [];
  for (const form of [...MERGE_FORMS[location.host], ...squash]) {
    const found = form.exec(subject);
    if (found) return validNumber(found[1]);
  }
  return null;
}

/** A commit as `messageArgs` prints it: its parents, then its message. */
export interface CommitMessage {
  readonly parents: readonly string[];
  readonly message: string;
}

/** `messageArgs`' answer: the parents (empty for a root commit) and the message. Null for any other form: it is no commit. */
export function parseCommit(output: string): CommitMessage | null {
  const [first = '', message, ...more] = output.split('\0');
  const parents = first.split(' ').filter((each) => each !== '');
  return message === undefined || more.length > 0 || !parents.every(isFullOid) ? null : { parents, message };
}

/**
 * The pull request a commit came from, offline. In this order:
 * 1. a merge commit's own merge form;
 * 2. the merge that brought the commit into the default branch (`bringing`, its message; `null` when none did);
 * 3. only when no merge brought it, the commit's own squash or subject form.
 * So "Fix crash", an issue reference, merged by #20 is #20, and a copied "Merge pull request #23 from …" on a
 * commit that is no merge, merged by #24, is #24.
 */
export function offlineNumber(location: PullRequestLocation, own: CommitMessage, bringing: string | null): number | null {
  if (own.parents.length >= 2) {
    const merged = pullRequestNumber(location, own.message, true);
    if (merged !== null) return merged;
  }
  if (bringing !== null) return pullRequestNumber(location, bringing, true);
  return pullRequestNumber(location, own.message);
}

/**
 * The ref that names the remote's default branch: its `HEAD`, as `git clone` sets it (`git remote set-head <remote>
 * --auto` sets it later). No branch name is assumed (UT-GIT-054): without it, the merge lookup is skipped.
 */
export function defaultBranchRef(remote: string): string {
  return `refs/remotes/${remote}/HEAD`;
}

/** A commit's parents and whole message (`parseCommit`). The operand is a full hash the caller resolved. */
export function messageArgs(sha: string): string[] {
  return ['log', '-1', '--format=%P%x00%B', '--end-of-options', sha];
}

/**
 * Every commit on a path from `sha` to `tip`, each with all its parents.
 *
 * Not with `--first-parent`: measured on git 2.25.0 and 2.56.0, `--ancestry-path --first-parent` lists nothing for a
 * commit that is not the merged branch's tip (its descendants on the branch are not walked), so the first-parent walk
 * is done here instead (`mergeThatBrought`).
 */
export function ancestryArgs(sha: string, tip: string): string[] {
  return ['rev-list', '--ancestry-path', '--parents', '--end-of-options', `${sha}..${tip}`];
}

/**
 * The merge commit that brought `sha` into the branch at `tip`, or `null`.
 *
 * `output` is `ancestryArgs`' answer: the descendants of `sha` that `tip` contains, each line `<commit> <parents>…`.
 * From `tip`, follow first parents while they are still descendants: the last one reached is the oldest commit of the
 * branch's own line that contains `sha`. When its first parent is `sha`, `sha` is on that line (a direct commit, a
 * fast-forward, or a merge commit itself), so no merge brought it; otherwise it is the merge. An empty answer is a
 * commit that `tip` does not contain, or `tip` itself.
 */
export function mergeThatBrought(sha: string, tip: string, output: string): string | null {
  const parents = new Map<string, string[]>();
  for (const line of output.split('\n')) {
    const [commit, ...rest] = line.trim().toLowerCase().split(/\s+/);
    if (commit) parents.set(commit, rest);
  }
  const target = sha.toLowerCase();
  let at = tip.toLowerCase();
  if (!parents.has(at)) return null;
  // Bounded by the map: each step moves to another listed commit, and a commit graph has no cycles.
  for (let steps = 0; steps < parents.size; steps += 1) {
    const first = parents.get(at)![0];
    if (first === undefined || !parents.has(first)) break;
    at = first;
  }
  const own = parents.get(at)!;
  return own.length >= 2 && own[0] !== target ? at : null;
}

/** Where a token for this location is kept and sent: its scheme, host and port, over https only; else `null`. */
export function tokenOrigin(location: PullRequestLocation): string | null {
  try {
    const url = new URL(location.origin);
    return url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** The secret storage key of an origin's token. */
export function tokenKey(origin: string): string {
  return `gongjubao.pullRequestToken:${origin}`;
}

/** The hosts whose API this asks: each one's endpoint is on the repository's own origin. */
const API_HOSTS: ReadonlySet<Host> = new Set(['bitbucketServer', 'gitlab', 'gitea']);

/**
 * The API request that lists the pull requests containing `sha`, or `null` for a host this does not ask.
 *
 * - Bitbucket Server and Data Center: `GET /rest/api/1.0/projects/{key}/repos/{slug}/commits/{sha}/pull-requests`
 *   (the 10.5 OpenAPI document, as `/api/latest/…`), with `Authorization: Bearer`.
 * - GitLab: `GET /api/v4/projects/{url-encoded path}/repository/commits/{sha}/merge_requests`, Bearer.
 * - Gitea and Forgejo: `GET /api/v1/repos/{owner}/{repo}/commits/{sha}/pull` (one pull request), `Authorization: token`.
 *
 * GitHub's and Bitbucket Cloud's APIs are on another origin (`api.github.com`, `api.bitbucket.org`), which the token
 * rule (sent only to the origin it was entered for) does not allow, and Azure DevOps has no commit-to-pull-request
 * GET; those three find their pull request offline only.
 */
export function apiRequest(location: PullRequestLocation, sha: string, token: string): { url: string; headers: Record<string, string> } | null {
  const origin = tokenOrigin(location);
  if (origin === null || !API_HOSTS.has(location.host) || !isFullOid(sha)) return null;
  // The project's segments are already escaped (`parseRemote`); GitLab's id is the whole path with `/` as `%2F`.
  const segments = location.project.split('/');
  // A dot segment would move the request to another endpoint of the same server once the URL is normalised.
  // Compared decoded (`%2e%2e`; `%2E`): `.git` is stripped after `new URL` normalised the path.
  // Twice: an scp remote's `%2e%2e` reaches here escaped again as `%252e%252e`, and a server may decode it twice.
  const decoded = (segment: string): string => {
    try {
      return decodeURIComponent(decodeURIComponent(segment));
    } catch {
      return '';
    }
  };
  if (segments.some((segment) => ['', '.', '..'].includes(decoded(segment)))) return null;
  let url: string;
  switch (location.host) {
    case 'bitbucketServer': {
      const [key = '', slug = ''] = segments.slice(-2);
      url = `${location.origin}/rest/api/1.0/projects/${key.startsWith('~') ? key : key.toUpperCase()}/repos/${slug}/commits/${sha}/pull-requests`;
      break;
    }
    case 'gitlab':
      url = `${location.origin}/api/v4/projects/${segments.join('%2F')}/repository/commits/${sha}/merge_requests`;
      break;
    default:
      if (segments.length !== 2) return null;
      url = `${location.origin}/api/v1/repos/${segments.join('/')}/commits/${sha}/pull`;
  }
  // The request goes to the token's own origin and nowhere else, at exactly the path built here.
  const parsed = new URL(url);
  if (parsed.origin !== origin || parsed.href !== url) return null;
  return {
    url,
    headers: {
      accept: 'application/json',
      authorization: location.host === 'gitea' ? `token ${token}` : `Bearer ${token}`,
    },
  };
}

/** A pull request an API named: its validated number and its title, shown as text only. */
export interface FoundPullRequest {
  readonly number: number;
  readonly title: string;
}

/**
 * The pull requests in an API answer, validated: only a positive integer number is kept, the title only as a string
 * of at most 200 characters. The page that opens is built from the number on the repository's own origin
 * (`pullRequestUrl`), never from a URL in the answer.
 */
export function parseApiAnswer(host: Host, body: unknown): FoundPullRequest[] {
  const entries = host === 'bitbucketServer'
    ? (typeof body === 'object' && body !== null && Array.isArray((body as { values?: unknown }).values) ? (body as { values: unknown[] }).values : [])
    : host === 'gitea' ? [body] : Array.isArray(body) ? body : [];
  const field = host === 'bitbucketServer' ? 'id' : host === 'gitlab' ? 'iid' : 'number';
  const found = new Map<number, FoundPullRequest>();
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null) continue;
    const number = validNumber((entry as Record<string, unknown>)[field]);
    if (number === null || found.has(number)) continue;
    const title = (entry as { title?: unknown }).title;
    found.set(number, { number, title: typeof title === 'string' ? shownTitle(title) : '' });
  }
  return [...found.values()];
}

/**
 * A host's title as the quick pick shows it: one line, no controls or bidirectional marks
 * (`shownText`), and no `$(` that VS Code would draw as an icon; at most 200 characters.
 */
export function shownTitle(title: string): string {
  return shownText(redactUrls(title.replace(/\s+/g, ' ')), 200, NOT_DRAWN_IN_TEXT).replaceAll('$(', '$ (');
}
