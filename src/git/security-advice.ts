import * as vscode from 'vscode';
import { tmpdir } from 'node:os';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';
import { gitSecurityAdvice, parseVersion } from '../core/git/version';
import type { GitExecutor } from './executor';

/** The global state key that keeps the advice from showing again once the user said so. */
const DISMISSED = 'gongjubao.gitSecurityAdvice.dismissed';

/**
 * REQ-GIT-087: at each activation, a warning when git is older than the security release of its line
 * (`GIT_SECURITY_RELEASES`), until the user picks **Don't Show Again**, which keeps it away for good. Advice only:
 * nothing is disabled.
 */
export async function adviseGitSecurity(git: Pick<GitExecutor, 'text'>, state: vscode.Memento): Promise<void> {
  if (state.get<boolean>(DISMISSED) === true) return;
  const advice = gitSecurityAdvice(parseVersion(await git.text(['--version'], { cwd: tmpdir() })));
  if (!advice) return;
  const never = vscode.l10n.t("Don't Show Again");
  if (await safeWindow.showWarningMessage(localise(advice), never) === never) await state.update(DISMISSED, true);
}
