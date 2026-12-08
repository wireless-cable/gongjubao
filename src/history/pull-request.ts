import * as vscode from 'vscode';
import {
  pullRequestUrl, pullRequestNumber, parseCommit, offlineNumber, defaultBranchRef, messageArgs, ancestryArgs,
  mergeThatBrought, tokenOrigin, tokenKey, apiRequest, parseApiAnswer, type FoundPullRequest, type PullRequestLocation,
} from '../core/history/pull-request';
import { commitUrl, linkRefusal, remoteCommitHash, remoteLocation, unknownHostMessage } from '../core/history/remote-url';
import { branchUrl, newPullRequestUrl, parseUpstream, remoteBranchOf, upstreamArgs } from '../core/history/branch-link';
import { resolveRef } from '../git/operations';
import { read, folderScope } from '../settings';
import { localise } from '../l10n';
import type { RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';

/** How long the host's API may take before the command gives up on it. */
const API_TIMEOUT_MS = 10_000;

/** A remote and where its pages are. */
interface Remote {
  readonly name: string;
  readonly url: string;
  readonly location: PullRequestLocation;
}

/**
 * Open the pull request a commit came from (REQ-EDT-057).
 *
 * Offline from git first; then, only with a token the user set for the remote's https origin and only in a trusted
 * workspace, the host's API (`apiRequest`); else the commit page is offered. The token lives in VS Code's secret
 * storage, keyed by that origin, and is sent only in the request's header to that origin, with redirects refused so it
 * cannot follow one elsewhere. The global `fetch` is the extension host's; whether VS Code's proxy settings
 * (`http.proxy`) apply to it depends on VS Code's `http.fetchAdditionalSupport` (unverified).
 */
export class PullRequests {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly secrets: vscode.SecretStorage,
  ) {}

  /** The repository's remote (`origin`, else the first), or `undefined` with the reason shown. */
  private async remote(root: string): Promise<Remote | undefined> {
    const remotes = await this.repositories.git.remoteNames(root);
    const name = remotes.includes('origin') ? 'origin' : remotes[0];
    if (!name) {
      void safeWindow.showInformationMessage(vscode.l10n.t('This repository has no remote to open.'));
      return undefined;
    }
    const url = (await this.repositories.git.configValue(root, `remote.${name}.url`)) ?? '';
    const location = remoteLocation(url, read<Record<string, unknown>>('openOnRemote.hosts', folderScope({ root })));
    if (!location) {
      void safeWindow.showWarningMessage(localise(unknownHostMessage(url || `remote.${name}.url`)));
      return undefined;
    }
    return { name, url, location };
  }

  async open(root: string, hash: string): Promise<void> {
    // A full object id only, as the commit links take (a short one could name a
    // branch, `cafe^{commit}`).
    const full = remoteCommitHash(hash);
    if (full === null) return;
    const remote = await this.remote(root);
    if (!remote) return;
    const sha = await resolveRef(this.repositories.git, root, `${full}^{commit}`);
    if (sha === '') return;
    const location = remote.location;

    const offline = await this.fromGit(root, remote, sha);
    if (offline !== null) return this.openUrl(pullRequestUrl(location, offline));

    const found = await this.fromHost(location, sha);
    if (found === 'failed') return;
    if (found.length === 1) return this.openUrl(pullRequestUrl(location, found[0]!.number));
    if (found.length > 1) {
      const picked = await vscode.window.showQuickPick(
        found.map((each) => ({ label: `#${each.number}`, description: each.title, number: each.number })),
        { title: vscode.l10n.t('Pull Requests Containing {0}', sha.slice(0, 8)) },
      );
      if (picked) await this.openUrl(pullRequestUrl(location, picked.number));
      return;
    }
    const openCommit = vscode.l10n.t('Open Commit on Remote');
    const answer = await safeWindow.showInformationMessage(
      vscode.l10n.t('No pull request was found for {0}.', sha.slice(0, 8)), openCommit);
    if (answer === openCommit) await this.openUrl(commitUrl(location, sha));
  }

  /**
   * REQ-EDT-058: the remote and branch a branch stands for, and where the remote's pages are; `undefined`
   * with the reason shown. A local branch is its upstream's branch (none: no page); a remote-tracking one names its own.
   */
  async branchTarget(root: string, name: string, kind: string): Promise<{ remote: Remote; branch: string } | undefined> {
    const git = this.repositories.git;
    const found = kind === 'remoteBranch'
      ? remoteBranchOf(name, await git.remoteNames(root))
      : parseUpstream(await git.text(upstreamArgs(name), { cwd: root }));
    if (!found) {
      void safeWindow.showInformationMessage(vscode.l10n.t('{0} has no upstream branch, so it has no page on a remote.', name));
      return undefined;
    }
    const url = (await git.configValue(root, `remote.${found.remote}.url`)) ?? '';
    const location = remoteLocation(url, read<Record<string, unknown>>('openOnRemote.hosts', folderScope({ root })));
    if (!location) {
      void safeWindow.showWarningMessage(localise(unknownHostMessage(url || `remote.${found.remote}.url`)));
      return undefined;
    }
    return { remote: { name: found.remote, url, location }, branch: found.branch };
  }

  /** The branch's page on its remote. */
  async openBranch(root: string, name: string, kind: string): Promise<void> {
    const target = await this.branchTarget(root, name, kind);
    if (target) await this.openUrl(branchUrl(target.remote.location, target.branch));
  }

  /**
   * The branch's pull request when one can be found, else the page that creates one. Found as Open Pull
   * Request finds a commit's (REQ-EDT-057), for the remote's tip of the branch: offline from a merge that brought it into
   * the default branch, then with a token from the host's API (Bitbucket Server, GitLab, Gitea). An open pull request on
   * GitHub, Bitbucket Cloud or Azure DevOps, or without a token, is not found here: the create page shows it instead.
   */
  async openForBranch(root: string, name: string, kind: string): Promise<void> {
    const target = await this.branchTarget(root, name, kind);
    if (!target) return;
    const { remote, branch } = target;
    const tip = await resolveRef(this.repositories.git, root, `refs/remotes/${remote.name}/${branch}^{commit}`);
    if (tip !== '') {
      const offline = await this.fromGit(root, remote, tip);
      if (offline !== null) return this.openUrl(pullRequestUrl(remote.location, offline));
      const found = await this.fromHost(remote.location, tip);
      if (found === 'failed') return;
      const first = found[0];
      if (first) return this.openUrl(pullRequestUrl(remote.location, first.number));
    }
    const head = (await this.repositories.git.textOrNull(['symbolic-ref', '-q', '--short', defaultBranchRef(remote.name)], { cwd: root }))?.trim() ?? '';
    const base = head.startsWith(`${remote.name}/`) ? head.slice(remote.name.length + 1) : null;
    await this.openUrl(newPullRequestUrl(remote.location, branch, base));
  }

  /** The number from git, in `offlineNumber`'s order. */
  private async fromGit(root: string, remote: Remote, sha: string): Promise<number | null> {
    const git = this.repositories.git;
    const own = parseCommit(await git.text(messageArgs(sha), { cwd: root }));
    // A merge commit's own form needs no walk.
    if (own.parents.length >= 2) {
      const merged = pullRequestNumber(remote.location, own.message, true);
      if (merged !== null) return merged;
    }
    const tip = await resolveRef(git, root, defaultBranchRef(remote.name));
    const merge = tip === '' ? null : mergeThatBrought(sha, tip, await git.text(ancestryArgs(sha, tip), { cwd: root }));
    const bringing = merge === null ? null : parseCommit(await git.text(messageArgs(merge), { cwd: root })).message;
    return offlineNumber(remote.location, own, bringing);
  }

  /** The host API's answer: `[]` with no token, for a host it does not ask, or in an untrusted workspace. */
  private async fromHost(location: PullRequestLocation, sha: string): Promise<FoundPullRequest[] | 'failed'> {
    const origin = tokenOrigin(location);
    if (origin === null || !vscode.workspace.isTrusted) return [];
    const secret = await this.secrets.get(tokenKey(origin));
    const request = secret ? apiRequest(location, sha, secret) : null;
    if (!request) return [];
    try {
      const response = await safeWindow.withProgress(
        { location: vscode.ProgressLocation.Window, title: vscode.l10n.t('Asking {0} for pull requests', origin) },
        () => fetch(request.url, { headers: request.headers, redirect: 'error', signal: AbortSignal.timeout(API_TIMEOUT_MS) }),
      );
      // Gitea answers 404 for a commit that no pull request merged: an answer, not a failure.
      if (response.status === 404 && location.host === 'gitea') return [];
      if (!response.ok) {
        void safeWindow.showWarningMessage(vscode.l10n.t('{0} did not list the pull requests: HTTP {1}.', origin, String(response.status)));
        return 'failed';
      }
      return parseApiAnswer(location.host, await response.json());
    } catch {
      // Offline, a timeout, a redirect, a proxy or an answer that is not JSON. The error's text is not shown.
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} did not answer the request for pull requests.', origin));
      return 'failed';
    }
  }

  private async openUrl(url: string): Promise<void> {
    // A configured server could name another scheme; only a web page is opened.
    const refusal = linkRefusal(url);
    if (refusal) {
      void safeWindow.showWarningMessage(localise(refusal));
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  /** The https origin whose token the commands set and clear, or `undefined` with the reason shown. */
  private async origin(root: string | undefined): Promise<string | undefined> {
    if (!root) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Open a file of a repository first.'));
      return undefined;
    }
    const remote = await this.remote(root);
    if (!remote) return undefined;
    const origin = tokenOrigin(remote.location);
    if (origin === null) {
      void safeWindow.showWarningMessage(vscode.l10n.t(
        'A token is sent over https only, and {0} is not https.', remote.location.origin));
    }
    return origin ?? undefined;
  }

  async setToken(root: string | undefined): Promise<void> {
    const origin = await this.origin(root);
    if (!origin) return;
    const entered = await vscode.window.showInputBox({
      title: vscode.l10n.t('Pull Request Token for {0}', origin),
      prompt: vscode.l10n.t('An access token that can read the repository. It is kept in VS Code\'s secret storage and sent only to {0}.', origin),
      password: true,
      ignoreFocusOut: true,
    });
    if (!entered?.trim()) return;
    await this.secrets.store(tokenKey(origin), entered.trim());
    void vscode.window.setStatusBarMessage(vscode.l10n.t('Token saved for {0}', origin), 3000);
  }

  async clearToken(root: string | undefined): Promise<void> {
    const origin = await this.origin(root);
    if (!origin) return;
    await this.secrets.delete(tokenKey(origin));
    void vscode.window.setStatusBarMessage(vscode.l10n.t('Token removed for {0}', origin), 3000);
  }
}
