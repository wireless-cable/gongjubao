/**
 * Opening a file on its remote host (REQ-EDT-050, REQ-EDT-051).
 *
 * REQ-EDT-051 is the one that shapes this module: **where the remote matches no known host
 * and no template is configured, the command must be disabled with an explanation and must
 * not construct a speculative URL.** So every function here returns `null` rather than a
 * best guess, and the caller has nothing to fall back on.
 *
 * A guessed URL is worse than no URL. It looks like it worked, it opens a 404 or — on a
 * self-hosted instance behind a different path layout — somebody else's file.
 */

import { message, type Message } from '../l10n/message';
import { isSafeExternalUrl } from '../git/containment';
import { isFullOid } from '../git/object-id';

export const HOSTS = ['github', 'gitlab', 'bitbucket', 'azure', 'bitbucketServer', 'gitea'] as const;
export type Host = (typeof HOSTS)[number];

/**
 * The kinds `gongjubao.openOnRemote.hosts` may name for a self-hosted server, and the link shape each one uses. One shape per kind.
 */
export const HOST_KINDS = {
  bitbucketServer: 'bitbucketServer',
  bitbucketCloud: 'bitbucket',
  github: 'github',
  gitlab: 'gitlab',
  azureDevOps: 'azure',
  gitea: 'gitea',
} as const satisfies Record<string, Host>;

export interface RemoteLocation {
  readonly host: Host;
  /** Scheme and authority, e.g. `https://github.com`. */
  readonly origin: string;
  /** Everything identifying the repository, e.g. `owner/repo`. */
  readonly project: string;
}

/**
 * Normalise a git remote URL.
 *
 * Both spellings git accepts: `https://host/owner/repo.git` and the scp-like
 * `git@host:owner/repo.git`. The scp form is not a URL and `new URL()` will not parse it,
 * which is why it is matched separately rather than coerced.
 */
export function parseRemote(url: string): { hostname: string; origin: string; path: string } | null {
  const trimmed = url.trim();
  if (trimmed === '') return null;

  const scp = /^(?:([^@/]+)@)?([^:/]+):(.+)$/.exec(trimmed);
  if (scp && !trimmed.includes('://')) {
    // The host must be a plain hostname, read as `new URL` reads it. `#`, `?`, `\\` or a
    // second `@` would make `detectHost` match one host and the origin name another (`x@evil.example#.gitlab.com:a/b`).
    let host: URL;
    try {
      host = new URL(`https://${scp[2] ?? ''}`);
    } catch {
      return null;
    }
    const hostname = host.hostname;
    if (hostname === '' || hostname !== (scp[2] ?? '').toLowerCase()) return null;
    // Escaped per segment as `new URL` escapes the other spelling, so `o r/x?y#z` stays in the path.
    const path = (scp[3] ?? '').replace(/\.git$/, '').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    return path === '' ? null : { hostname, origin: host.origin, path };
  }

  try {
    const parsed = new URL(trimmed);
    // Credentials in a remote URL must not travel into a browser URL.
    const path = parsed.pathname.replace(/\.git$/, '').replace(/^\/+/, '');
    // An `ssh://` (or `git://`) remote's page is on https at the same host; its port is git's (Bitbucket Server: 7999).
    const web = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    return path === ''
      ? null
      : { hostname: parsed.hostname, origin: web ? `${parsed.protocol}//${parsed.host}` : `https://${parsed.hostname}`, path };
  } catch {
    return null;
  }
}

/**
 * Which host this is, or `null` when we do not know.
 *
 * Matched on the hostname, and deliberately not on "does the path look like owner/repo" —
 * a self-hosted GitLab at `git.example.com` has GitLab's path layout and an unrecognisable
 * hostname, and guessing from shape is exactly the speculation REQ-EDT-051 forbids. Such a
 * remote needs the configured template, and the command says so.
 */
export function detectHost(hostname: string): Host | null {
  const name = hostname.toLowerCase();
  if (name === 'github.com' || name.endsWith('.github.com')) return 'github';
  if (name === 'gitlab.com' || name.endsWith('.gitlab.com')) return 'gitlab';
  if (name === 'bitbucket.org' || name.endsWith('.bitbucket.org')) return 'bitbucket';
  if (name === 'dev.azure.com' || name.endsWith('.visualstudio.com')) return 'azure';
  return null;
}

/**
 * A self-hosted server named in `gongjubao.openOnRemote.hosts` (server URL → kind),
 * matched on the remote's hostname; the browser URL starts at the configured URL, so an instance
 * under a context path (`https://host/bitbucket/`) keeps it. `null` for a hostname not named or a
 * kind not known: REQ-EDT-051's no guessing.
 */
export function configuredHost(
  hostname: string,
  hosts: Readonly<Record<string, unknown>> | undefined,
): { host: Host; origin: string } | null {
  for (const [server, kind] of Object.entries(hosts ?? {})) {
    if (typeof kind !== 'string' || !Object.hasOwn(HOST_KINDS, kind)) continue;
    let url: URL;
    try {
      url = new URL(server);
    } catch {
      continue;
    }
    if (url.hostname.toLowerCase() !== hostname.toLowerCase()) continue;
    return { host: HOST_KINDS[kind as keyof typeof HOST_KINDS], origin: `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}` };
  }
  return null;
}

/**
 * The repository's path under a configured server URL: a server at `https://host/tfs/` with the
 * clone `https://host/tfs/Coll/Proj/_git/Repo` is `Coll/Proj/_git/Repo`, so the context path is not doubled.
 */
export function projectUnder(origin: string, path: string): string {
  let prefix: string;
  try {
    prefix = new URL(origin).pathname.replace(/^\/+|\/+$/g, '');
  } catch {
    return path;
  }
  return prefix !== '' && path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : path;
}

interface FileLocation {
  readonly revision: string;
  readonly path: string;
  readonly startLine?: number;
  readonly endLine?: number;
  /** Every selected range, first to last, as [start, end]; Bitbucket Server links them all, the others the first. */
  readonly ranges?: readonly (readonly [number, number])[];
}

/**
 * Build the browser URL, or `null` when the host is unknown.
 *
 * The vendors' pages were looked up on 2026-11-16 and only GitHub's could be read
 * (https://docs.github.com/en/enterprise-server@latest/repositories/working-with-files/using-files/getting-permanent-links-to-files:
 * `blob/<sha>/<path>`, `#L<n>`). Atlassian's, Microsoft's, Gitea's and Forgejo's link pages answered
 * 404, and GitLab's (https://docs.gitlab.com/user/project/repository/files/) names no format; those
 * shapes are each forge's own permalinks as its UI copies them, unverified against a live server.
 * Bitbucket Server's is taken from a real server's links. Only Bitbucket Server links several ranges; the rest the first.
 *
 * The GitHub shape is the specification's own acceptance —
 * `.../blob/<sha>/<path>#L10-L20` — and is therefore verified. The other three are
 * transcribed from each host's documented layout and have **not** been checked against a
 * live instance; that is recorded here rather than implied, because a URL that is merely
 * plausible is the thing REQ-EDT-051 is about.
 */
export function fileUrl(location: RemoteLocation, file: FileLocation): string | null {
  const path = file.path.split('/').map(encodeURIComponent).join('/');
  const base = `${location.origin}/${location.project}`;
  const ranges = file.ranges ?? (file.startLine === undefined ? [] : [[file.startLine, file.endLine ?? file.startLine] as const]);
  const lines = ranges[0]?.[0];
  const last = ranges[0]?.[1];

  switch (location.host) {
    case 'github': {
      const fragment = lines === undefined ? '' : last === lines ? `#L${lines}` : `#L${lines}-L${last}`;
      return `${base}/blob/${file.revision}/${path}${fragment}`;
    }
    case 'gitlab': {
      const fragment = lines === undefined ? '' : last === lines ? `#L${lines}` : `#L${lines}-${last}`;
      return `${base}/-/blob/${file.revision}/${path}${fragment}`;
    }
    case 'bitbucket': {
      const fragment = lines === undefined ? '' : last === lines ? `#lines-${lines}` : `#lines-${lines}:${last}`;
      return `${base}/src/${file.revision}/${path}${fragment}`;
    }
    case 'bitbucketServer': {
      // Bitbucket Server and Data Center link at the commit (`?at=<sha>`), as every other host here does.
      const at = `?at=${encodeURIComponent(file.revision)}`;
      const fragment = ranges.length === 0 ? '' : `#${ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',')}`;
      return `${bitbucketServerRepository(location)}/browse/${path}${at}${fragment}`;
    }
    case 'gitea': {
      // Gitea and Forgejo: `src/commit/<sha>`, GitHub's fragment.
      const fragment = lines === undefined ? '' : last === lines ? `#L${lines}` : `#L${lines}-L${last}`;
      return `${base}/src/commit/${file.revision}/${path}${fragment}`;
    }
    case 'azure': {
      const query = new URLSearchParams({ path: `/${file.path}`, version: `GC${file.revision}` });
      if (lines !== undefined) {
        query.set('line', String(lines));
        query.set('lineEnd', String(last));
        query.set('lineStartColumn', '1');
        query.set('lineEndColumn', '1');
      }
      return `${base}?${query.toString()}`;
    }
  }
}

/**
 * A Bitbucket Server repository's page. `/scm/<key>/<slug>` over https, `/<key>/<slug>` over ssh, after any context
 * path of the clone URL: the last two segments. The key is upper-case in the page's path, lower in clones; a
 * personal repository's `~user` is `users/user`.
 */
export function bitbucketServerRepository(location: RemoteLocation): string {
  const [key = '', slug = ''] = location.project.split('/').slice(-2);
  // The segments come from `parseRemote` already escaped: escaping them again would double a `%`.
  const owner = key.startsWith('~') ? `users/${key.slice(1)}` : `projects/${key.toUpperCase()}`;
  return `${location.origin}/${owner}/repos/${slug}`;
}

/**
 * REQ-EDT-056: a commit's page on its host. Checked on 2026-11-24 on public repositories: GitHub and
 * GitLab answer 200 for a real hash and 404 for a made-up one; Forgejo (Codeberg, Gitea's layout) shows the commit.
 * Bitbucket Cloud's page answers 200 for any hash, and Azure DevOps and Bitbucket Server were not reached: those
 * three are each forge's own commit link, unverified against a live server.
 */
export function commitUrl(location: RemoteLocation, sha: string): string {
  const base = `${location.origin}/${location.project}`;
  switch (location.host) {
    case 'github':
    case 'gitea':
    case 'azure': return `${base}/commit/${sha}`;
    case 'gitlab': return `${base}/-/commit/${sha}`;
    case 'bitbucket': return `${base}/commits/${sha}`;
    case 'bitbucketServer': return `${bitbucketServerRepository(location)}/commits/${sha}`;
  }
}

/** The commit a commit link names, a full object id only (40 or 64 hex), else `null`. */
export function remoteCommitHash(value: unknown): string | null {
  return typeof value === 'string' && isFullOid(value) ? value : null;
}

/**
 * Why a link is neither opened nor copied, or `null`. `openExternal` follows any scheme, and the
 * templates are user configuration: a link is http or https and nothing else, on the clipboard as in the browser.
 */
export function linkRefusal(url: string): Message | null {
  return isSafeExternalUrl(url) ? null : message('The link was not opened or copied: {0} is not http or https.', url);
}

/**
 * Where a remote URL's pages are: a server named in `gongjubao.openOnRemote.hosts` first, then the
 * public hostnames; `null` for anything else, which only a template may link (REQ-EDT-051).
 */
export function remoteLocation(url: string, hosts: Readonly<Record<string, unknown>> | undefined): RemoteLocation | null {
  const parsed = parseRemote(url);
  if (!parsed) return null;
  const configured = configuredHost(parsed.hostname, hosts);
  if (configured) return { ...configured, project: projectUnder(configured.origin, parsed.path) };
  const host = detectHost(parsed.hostname);
  return host ? { host, origin: parsed.origin, project: parsed.path } : null;
}

/**
 * Fill a user-configured template.
 *
 * The escape hatch for a self-hosted instance. `{revision}`, `{path}`, `{startLine}` and
 * `{endLine}` are substituted; an empty template means there is none, and the caller must
 * then disable the command rather than invent something.
 */
export function templateUrl(template: string, file: FileLocation): string | null {
  if (template.trim() === '') return null;
  return template
    .replaceAll('{revision}', file.revision)
    .replaceAll('{path}', file.path.split('/').map(encodeURIComponent).join('/'))
    .replaceAll('{startLine}', String(file.startLine ?? ''))
    .replaceAll('{endLine}', String(file.endLine ?? file.startLine ?? ''));
}

/**
 * REQ-EDT-051: what the user is told when nothing can be built.
 *
 * The setting id is an argument rather than part of the sentence, for the same reason
 * `locate.ts` passes `git.path` as one: it is a key the user types into their settings, so
 * REQ-A11Y-022 keeps it out of the translated text.
 */
export function unknownHostMessage(url: string, setting = 'gongjubao.openOnRemote.template'): Message {
  return message('Open on Remote does not know the host for {0}. Set {1} to a URL template'
    + ' for it.', withoutCredentials(url), setting);
}

/**
 * A remote URL as it may be shown: without a password or token in its user info.
 * `https://user:secret@host/r` is shown as `https://host/r`; an scp-like `user:secret@host:r` as `host:r`.
 */
export function withoutCredentials(url: string): string {
  // An scp-like remote is no URL, though `new URL` reads `user:secret@host:r` as one with the scheme `user:`.
  if (!url.includes('://')) return url.replace(/^[^@/]*:[^@/]*@/, '');
  try {
    const parsed = new URL(url);
    if (parsed.username !== '' || parsed.password !== '') {
      parsed.username = '';
      parsed.password = '';
      return parsed.href;
    }
    return url;
  } catch {
    return url.replace(/\/\/[^@/]*@/, '//');
  }
}
