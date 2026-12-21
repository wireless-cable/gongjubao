import * as vscode from 'vscode';
import {
  parseRemote, remoteLocation, fileUrl, commitUrl, templateUrl, unknownHostMessage, linkRefusal, type RemoteLocation,
} from '../core/history/remote-url';
import { resolveRef } from '../git/operations';
import { read, folderScope } from '../settings';
import { localise } from '../l10n';
import type { RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';

/** The scheme check, for the clipboard as for the browser; true when refused, with the reason shown. */
function refused(url: string): boolean {
  const refusal = linkRefusal(url);
  if (refusal) void safeWindow.showWarningMessage(localise(refusal));
  return refusal !== null;
}

/**
 * Open a web page in the browser, http or https only. VS Code asks the user first, but not for a domain that the
 * user trusts. As a string, which `vscode.open` takes for a web address: `vscode.Uri` decodes the escapes, so
 * `?q=a%26b` would open as `?q=a&b`.
 */
export async function openUrl(url: string): Promise<void> {
  if (refused(url)) return;
  await vscode.commands.executeCommand('vscode.open', new URL(url).href);
}

/**
 * Open, or copy a link to, a file on its remote host (REQ-EDT-050, REQ-EDT-051).
 *
 * The whole shape of this class is REQ-EDT-051: **never guess a host.** `build()` returns
 * `null` and the caller tells the user why, rather than assembling something plausible.
 * A guessed URL is worse than no URL — it looks like it worked, and lands on a 404 or, on
 * a self-hosted instance with a different path layout, somebody else's file.
 */
export class RemoteLinks {
  constructor(private readonly repositories: RepositoryManager) {}

  /**
   * The URL for a file at a revision, or `null` with the reason already shown.
   *
   * The revision is the **commit**, never the branch name. A link to `main/src/a.ts` says
   * something different next week; a link to a sha says the same thing for ever, which is
   * the point of sharing one.
   */
  private async build(
    uri: vscode.Uri,
    ranges: readonly vscode.Range[] = [],
  ): Promise<string | null> {
    const target = this.repositories.locate(uri);
    if (!target) return null;
    const remote = await this.remote(target.root);
    if (!remote) return null;

    const revision = await resolveRef(this.repositories.git, target.root, 'HEAD');
    if (revision === '') return null;

    const lines = ranges.map((range) => [range.start.line + 1, range.end.line + 1] as const);
    const first = lines[0];
    const file = {
      revision,
      path: target.path,
      ...(first ? { startLine: first[0], endLine: first[1], ranges: lines } : {}),
    };

    if (remote.location) return fileUrl(remote.location, file);
    // REQ-EDT-051: no known host and no template means the command is unavailable and
    // says so. It does not fall back to a shape that merely resembles one of the four.
    const templated = templateUrl(read<string>('openOnRemote.template', folderScope(target)) ?? '', file);
    if (templated) return templated;
    void safeWindow.showWarningMessage(localise(unknownHostMessage(remote.url)));
    return null;
  }

  /**
   * The remote the links go to (`origin`, else the first), and where its pages are: the configured server
   * before the public hostnames, `location` null when neither knows it. `null` with the reason shown when there is
   * no remote or its URL cannot be read.
   */
  private async remote(root: string): Promise<{ name: string; url: string; location: RemoteLocation | null } | null> {
    const remotes = await this.repositories.git.remoteNames(root);
    const name = remotes.includes('origin') ? 'origin' : remotes[0];
    if (!name) {
      void safeWindow.showInformationMessage(vscode.l10n.t('This repository has no remote to open.'));
      return null;
    }
    const url = (await this.repositories.git.configValue(root, `remote.${name}.url`)) ?? '';
    if (!parseRemote(url)) {
      void safeWindow.showWarningMessage(localise(unknownHostMessage(url || `remote.${name}.url`)));
      return null;
    }
    return { name, url, location: remoteLocation(url, read<Record<string, unknown>>('openOnRemote.hosts', folderScope({ root }))) };
  }

  /**
   * REQ-EDT-056: a commit's page, or `null` with the reason shown. A commit no ref of the remote
   * contains has no page there yet: the user is told so and asked, rather than sent to a 404 without a word.
   */
  private async commitLink(root: string, sha: string, action: string): Promise<string | null> {
    const remote = await this.remote(root);
    if (!remote) return null;
    const url = remote.location
      ? commitUrl(remote.location, sha)
      : templateUrl(read<string>('openOnRemote.commitTemplate', folderScope({ root })) ?? '', { revision: sha, path: '' });
    if (!url) {
      void safeWindow.showWarningMessage(localise(unknownHostMessage(remote.url, 'gongjubao.openOnRemote.commitTemplate')));
      return null;
    }
    const contained = await this.repositories.git.text(
      ['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${sha}`, `refs/remotes/${remote.name}/`], { cwd: root });
    if (contained.trim() !== '') return url;
    const chosen = await safeWindow.showWarningMessage(
      vscode.l10n.t('{0} is not on {1} yet, so its page may not exist there.', sha.slice(0, 8), remote.name), action);
    return chosen === action ? url : null;
  }

  async openCommit(root: string, sha: string): Promise<void> {
    const url = await this.commitLink(root, sha, vscode.l10n.t('Open Anyway'));
    if (url) await openUrl(url);
  }

  async copyCommitLink(root: string, sha: string): Promise<void> {
    const url = await this.commitLink(root, sha, vscode.l10n.t('Copy Anyway'));
    if (!url || refused(url)) return;
    await vscode.env.clipboard.writeText(url);
    void vscode.window.setStatusBarMessage(vscode.l10n.t('Link copied'), 3000);
  }

  async open(uri: vscode.Uri, ranges?: readonly vscode.Range[]): Promise<void> {
    const url = await this.build(uri, ranges);
    if (url) await openUrl(url);
  }

  async copyLink(uri: vscode.Uri, ranges?: readonly vscode.Range[]): Promise<void> {
    const url = await this.build(uri, ranges);
    if (!url || refused(url)) return;
    await vscode.env.clipboard.writeText(url);
    void vscode.window.setStatusBarMessage(vscode.l10n.t('Link copied'), 3000);
  }
}
