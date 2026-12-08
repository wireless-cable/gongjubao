import * as vscode from 'vscode';
import { localise } from '../l10n';
import type { Message } from '../core/l10n/message';
import { accessSync, constants } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { locateGit, type LocateResult } from '../core/git/locate';
import { read } from '../settings';
import { safeWindow } from '../notify/messages';

/**
 * Resolves the `git` executable the way VS Code does (REQ-ARC-022):
 * `gongjubao.git.path`, then `git.path`, then `PATH`.
 */

/** Whether `path` is a file this process may execute. Shared with the external tools. */
export const isExecutable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** Candidate `git` binaries on `PATH`, in `PATH` order. */
function candidatesOnPath(env = process.env): string[] {
  const names = process.platform === 'win32' ? ['git.exe', 'git.cmd'] : ['git'];
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  return dirs.flatMap((dir) => names.map((name) => join(dir, name)));
}

/**
 * A configured path is made absolute before it is checked.
 *
 * `isExecutable` looks relative to the extension host's working directory; `spawn` resolves a
 * relative command against the *child's* `cwd`, which is the repository. Measured: with
 * `bin/git` in a repository and a relative command, the host's check said no and the spawn ran
 * the repository's file. Resolved once here, the check and the spawn name the same file.
 */
const absolute = (value: string | string[] | null | undefined): string | string[] | null | undefined =>
  Array.isArray(value) ? value.map((entry) => resolve(entry)) : typeof value === 'string' && value !== '' ? resolve(value) : value;

export function resolveGitPath(scope?: vscode.ConfigurationScope): LocateResult {
  return locateGit({
    override: absolute(read<string | null>('git.path', scope)) as string | null,
    builtIn: absolute(vscode.workspace.getConfiguration('git', scope ?? null).get<string | string[]>('path')),
    onPath: candidatesOnPath(),
    exists: isExecutable,
  });
}

/**
 * Report a resolution failure with the setting to change, not just "git not found"
 * (REQ-ARC-022 wants it actionable). One notification, never one per repository.
 */
export async function reportResolutionFailure(reason: Message): Promise<void> {
  const openSettings = vscode.l10n.t('Open Settings');
  const choice = await safeWindow.showErrorMessage(localise(reason), openSettings);
  if (choice === openSettings) {
    await vscode.commands.executeCommand('workbench.action.openSettings', 'gongjubao.git.path');
  }
}
