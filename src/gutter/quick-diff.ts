import * as vscode from 'vscode';
import { DiffProvider } from '../diff/content';
import { INDEX } from '../core/diff/revision';
import type { RepositoryManager } from '../repository/manager';

/**
 * Gutter change markers (REQ-EDT-001, REQ-EDT-005).
 *
 * `QuickDiffProvider` hands VS Code the *original* document and the platform computes and
 * draws the markers itself — which is why REQ-EDT-001 asks for it rather than for
 * decorations: the rendering, the theming and the accessibility all come for free, and
 * REQ-ARC-013's ban on smuggling CSS through `textDecoration` never comes near it.
 *
 * Reached through a `SourceControl` because the stable API exposes it nowhere else
 * (`registerQuickDiffProvider` is not in the pinned typings; measured). This
 * one deliberately creates no resource groups: REQ-ARC-001 forbids duplicating the
 * built-in provider's Changes and Staged, and the architectural rule enforces exactly
 * that.
 *
 * **Only when the built-in Git draws no markers**. A `SourceControl` is listed
 * in Source Control's Repositories as if it were one, and "GongJuBao" read as a repository
 * that is not there. VS Code's own Git already marks the gutter against the index, which is
 * REQ-EDT-001's ask; this provider is needed only where it does not run — `git.enabled` off,
 * which is REQ-ARC-002's stand-down — and is then named for what it is.
 *
 * ponytail: the setting is the only signal. Asking whether `vscode.git` is installed is
 * `getExtension`, which REQ-ARC-003 (and its architecture rule) forbids, so a profile with the
 * built-in Git extension *disabled* but `git.enabled` left on gets no markers. Upgrade path:
 * `registerQuickDiffProvider` once the stable API has it, and no SourceControl at all.
 */
export class QuickDiff implements vscode.QuickDiffProvider, vscode.Disposable {
  private control: vscode.SourceControl | undefined;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(private readonly repositories: RepositoryManager) {
    this.sync();
    this.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration('git.enabled')) this.sync(); }),
    );
  }

  /** Whether this extension's markers are on, which is when the built-in Git's are not. */
  get active(): boolean {
    return this.control !== undefined;
  }

  private sync(): void {
    const builtIn = vscode.workspace.getConfiguration('git').get<boolean>('enabled') !== false;
    if (builtIn && this.control) {
      this.control.dispose();
      this.control = undefined;
    } else if (!builtIn && !this.control) {
      this.control = vscode.scm.createSourceControl('gongjubao', vscode.l10n.t('GongJuBao gutter markers'));
      this.control.quickDiffProvider = this;
      // No resource groups, and no input box: the changes tree and the message editor are
      // this extension's surfaces, and a second set here would be the duplication
      // REQ-ARC-001 rules out.
      this.control.inputBox.visible = false;
    }
  }

  /**
   * The document a change is measured against.
   *
   * The index, so the gutter shows what is *not yet staged* — the question a user editing
   * a file is actually asking, and the distinction REQ-EDT-005 wants visible. Measuring
   * against HEAD instead would mark staged work as unstaged.
   */
  provideOriginalResource(uri: vscode.Uri): vscode.Uri | undefined {
    /**
     * **`locate`, never the resolver directly**: the resolver takes workspace paths, not an `fsPath`.
     *
     * `PathResolver`'s path space is the workspace-relative one of REQ-GIT-030, and this used
     * to hand it `uri.fsPath`. An absolute path matches no relative root except `''` — and
     * `''` contains everything — so in a monorepo whose folder is itself a repository, every
     * file in every nested repository resolved to the **outer** one. Reported in exactly those
     * terms: *"the repo is in src/1234-build/.git, but the check checked for src/.git repo"*,
     * with the console showing `git show :0:<path>` failing against a repository that had
     * never tracked the file.
     *
     * `RepositoryManager.locate` converts into the workspace path space first, which is its
     * whole reason for existing — and its own doc comment already recorded four surfaces
     * getting this wrong before. This was the fifth.
     */
    const target = this.repositories.locate(uri);
    if (!target) return undefined;

    return DiffProvider.uriFor({
      repositoryRoot: target.root,
      path: target.path,
      revision: INDEX,
    });
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
    this.control?.dispose();
    this.control = undefined;
  }
}
