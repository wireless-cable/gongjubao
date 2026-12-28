import * as vscode from 'vscode';
import { rootsDiverged, divergenceWarning } from '../core/branches/manage';
import { resolveRepository } from '../git/operations';
import { localise } from '../l10n';
import { read } from '../settings';
import type { Repository, RepositoryManager } from '../repository/manager';
import type { Asking } from '../core/question';
import { headNow, unchanged } from '../commit/files-now';
import { askEither, changedMeanwhile } from '../notify/question';

/**
 * The repositories a branch operation acts on (REQ-BRN-070).
 *
 * With `branchOperationsOnAllRoots` on and more than one repository open: every one of them —
 * after the divergence warning when they are not all on the same branch, and none at all if
 * the user declines it, because the requirement forbids silently acting on a subset. With it
 * off, or one repository: the one the caller named, or the one the user picks, as before.
 *
 * Checkout, New Branch, Merge and Rebase all ask this.
 */
export async function branchTargets(repositories: RepositoryManager, repository?: Repository, page?: Asking): Promise<Repository[]> {
  const all = repositories.all;
  if (all.length <= 1 || !read<boolean>('branchOperationsOnAllRoots')) {
    const target = await resolveRepository(repositories, repository);
    return target ? [target] : [];
  }

  const heads = () => Promise.all(all.map((each) => headNow(repositories.git, each.root)));
  const before = await heads();
  const roots = all.map((each) => ({ label: each.identity.label, branch: each.state.branch }));
  if (!rootsDiverged(roots)) return [...all];

  // The label is localised and the comparison uses it: `showWarningMessage` returns the string
  // it displayed, so matching the English constant would read every non-English confirmation
  // as a refusal.
  const anyway = vscode.l10n.t('Act on Every Root Anyway');
  const warning = localise(divergenceWarning(roots));
  const proceed = await askEither(page, { repository: null, message: warning, page: { title: vscode.l10n.t('Act on every root?'), text: warning }, buttons: [anyway] });
  if (proceed !== anyway) return [];
  const now = await heads();
  if (before.every((head, at) => unchanged(head, now[at]))) return [...all];
  changedMeanwhile(anyway);
  return [];
}
