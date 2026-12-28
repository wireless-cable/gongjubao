import * as vscode from 'vscode';
import {
  asksTheHost, hostSignatureOf, pendingHashes, retriable,
  COMMITS_PER_REQUEST, MAX_REQUESTS_PER_PAGE,
  type HostSignature, type HostVerificationSetting,
} from '../core/log/host-verification';
import { detectHost, parseRemote } from '../core/history/remote-url';
import { BoundedCache } from '../core/cache/bounded';
import { read } from '../settings';
import type { RepositoryManager } from '../repository/manager';
import type { Repository } from '../repository/manager';

/** The only host this file talks to — see `commits()`. */
const API = 'https://api.github.com';

/**
 * Asking GitHub whether it verified a commit's signature (REQ-LOG-119).
 *
 * **The first network call this extension has ever made**, and the guard rails are the reason
 * it is allowed to exist at all: off unless asked for, never in an untrusted workspace, never
 * prompting for a credential, never blocking a page of log, and falling back to git's own
 * answer — which is a different claim and stays visible beside it — whenever the network,
 * the account or the host cannot answer.
 *
 * `fetch` is the runtime's, not a dependency: this project has zero runtime dependencies and
 * adding an HTTP client to make one request shape would be the largest thing in the bundle.
 */

/** How many repositories keep their answers. Each holds at most one page's worth. */
const REPOSITORIES = 4;
/** Answers per repository. Ten pages of a hundred, which is what the budget can fetch. */
const ANSWERS = 1_000;

interface Reply {
  readonly sha?: unknown;
  readonly commit?: { readonly verification?: { verified?: unknown; reason?: unknown } };
}

export class HostVerification {
  /** Per repository, so two repositories in one window do not share a rate limit's worth. */
  private readonly answers = new BoundedCache<string, BoundedCache<string, HostSignature>>(REPOSITORIES);
  /**
   * Repositories that answered in a way no later row can change (REQ-LOG-119).
   *
   * Offline, unauthenticated, rate-limited, "not on that host": each holds for the whole page,
   * so a retry per row turns one wrong answer into a thousand requests. The acceptance says
   * "no request is retried per row" and this is where that is kept.
   */
  private readonly refused = new Set<string>();

  constructor(private readonly repositories: RepositoryManager) {}

  private get setting(): HostVerificationSetting {
    return read<string>('log.hostVerification') === 'github' ? 'github' : 'off';
  }

  /** What is already known for a repository, so the view can render without waiting. */
  known(root: string): ReadonlyMap<string, HostSignature> {
    const cached = this.answers.get(root);
    const out = new Map<string, HostSignature>();
    if (cached) for (const hash of cached.keys()) out.set(hash, cached.get(hash) as HostSignature);
    return out;
  }

  /**
   * Ask about the hashes on a page, and return only what changed.
   *
   * Never awaited by `load`: the rows are on screen first and the answers arrive as an update,
   * which is REQ-LOG-119's "MUST NOT block a page of log on a request". A caller that has
   * nothing new to show gets an empty map and sends no message.
   */
  async verify(repository: Repository, hashes: readonly string[]): Promise<Map<string, HostSignature>> {
    const found = new Map<string, HostSignature>();
    if (this.refused.has(repository.root)) return found;

    const remote = await this.remoteFor(repository);
    const session = await this.session();
    const decided = asksTheHost({
      setting: this.setting,
      trusted: this.repositories.git.trusts(repository.root),
      host: remote ? detectHost(remote.hostname) : null,
      hasSession: session !== undefined,
    });
    if (!decided || !remote || !session) return found;

    const cache = this.cacheFor(repository.root);
    const pending = pendingHashes(hashes, new Set(cache.keys()));
    if (pending.length === 0) return found;

    const wanted = new Set(pending);
    // GitHub answers with the `verification` object on every entry of list-commits, which is
    // what makes a page ~10 requests rather than one per row. The walk follows the ancestry of
    // the first hash the page asked about, which *is* the log's own order for an unfiltered
    // view; under a filter the rows that do not appear in that walk stay `unknown`, and
    // `unknown` renders as nothing rather than as a claim.
    let from = pending[0] as string;
    for (let request = 0; request < MAX_REQUESTS_PER_PAGE && wanted.size > 0; request += 1) {
      const page = await this.commits(remote, session, from);
      if (page === null) {
        // Whatever it was, it is true for the whole page. Nothing here is retried per row.
        this.refused.add(repository.root);
        return found;
      }
      if (page.length === 0) break;

      for (const entry of page) {
        if (typeof entry.sha !== 'string') continue;
        const state = hostSignatureOf(entry.commit?.verification);
        cache.set(entry.sha, state);
        if (wanted.delete(entry.sha)) found.set(entry.sha, state);
      }
      const last = page.at(-1);
      if (!last || typeof last.sha !== 'string' || last.sha === from) break;
      from = last.sha;
    }
    return found;
  }

  /**
   * One page of list-commits, or `null` for an answer no row can improve on.
   *
   * The two are kept apart deliberately: an empty array means "the host has no more commits
   * here", which is an answer, and `null` means "do not ask again about this repository".
   */
  private async commits(
    remote: { hostname: string; path: string },
    session: vscode.AuthenticationSession,
    sha: string,
  ): Promise<Reply[] | null> {
    // One host, by name. The GitHub Enterprise branch that stood here —
    // an Enterprise API URL built from the remote's own hostname — was unreachable, because
    // `asksTheHost` answers yes only for `github.com` and `*.github.com`, and it would have
    // sent the user's `repo`-scoped token to whatever host `.git/config` named. If Enterprise
    // support is ever wanted, the host comes from the user's settings, never from the remote.
    const repository = remote.path.replace(/\.git$/, '');
    const url = `${API}/repos/${repository}/commits`
      + `?sha=${encodeURIComponent(sha)}&per_page=${COMMITS_PER_REQUEST}`;

    try {
      const response = await fetch(url, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${session.accessToken}`,
          'x-github-api-version': '2022-11-28',
        },
      });
      if (!response.ok) return retriable(response.status) ? [] : null;
      const body = (await response.json()) as unknown;
      return Array.isArray(body) ? (body as Reply[]) : null;
    } catch {
      // Offline, DNS, a proxy: a condition of the network rather than of this commit.
      return null;
    }
  }

  /**
   * The GitHub session, if the user has already granted one.
   *
   * `silent` rather than `createIfNone`: REQ-SYN-002 forbids prompting for credentials, and a
   * feature that is off by default has no business opening an account picker. A user who has
   * not granted access gets no answers and no interruption; VS Code's accounts menu is where
   * they say yes.
   */
  private async session(): Promise<vscode.AuthenticationSession | undefined> {
    if (this.setting === 'off') return undefined;
    try {
      return await vscode.authentication.getSession('github', ['repo'], { silent: true });
    } catch {
      return undefined;
    }
  }

  /** The origin remote's URL, parsed. Nothing is asked of a repository without one. */
  private async remoteFor(repository: Repository): Promise<{ hostname: string; path: string } | null> {
    const remotes = await this.repositories.git.remoteNames(repository.root);
    const name = remotes.includes('origin') ? 'origin' : remotes[0];
    if (!name) return null;
    const url = await this.repositories.git.configValue(repository.root, `remote.${name}.url`);
    return url ? parseRemote(url) : null;
  }

  private cacheFor(root: string): BoundedCache<string, HostSignature> {
    const existing = this.answers.get(root);
    if (existing) return existing;
    const created = new BoundedCache<string, HostSignature>(ANSWERS);
    this.answers.set(root, created);
    return created;
  }

  /** A setting change or a new session is a reason to ask again. */
  reset(): void {
    this.refused.clear();
    this.answers.clear();
  }
}
