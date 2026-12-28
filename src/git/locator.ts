import * as vscode from 'vscode';
import { localise } from '../l10n';
import type { Message } from '../core/l10n/message';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter } from 'node:path';
import { configuredGits, gitsOnPath, isRelativeGit, locateGit, type LocateResult } from '../core/git/locate';
import { isWithin } from '../core/workspace/paths';
import { SECTION } from '../settings';
import { safeWindow } from '../notify/messages';

/**
 * Resolves the `git` executable the way VS Code does (REQ-ARC-022):
 * `gongjubao.git.path`, then `git.path`, then `PATH`.
 */

/** Whether `path` is a file this process may execute. Shared with the external tools. */
export const isExecutable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * A setting that names a program, from the user's settings (a remote's machine settings are among them) or its
 * default, never from a workspace or a folder. `get` answers with a workspace's value for `git.path` while the
 * built-in Git extension, which declares it machine-scoped, is disabled, and in Restricted Mode too.
 */
function userValue<T>(section: string, key: string): T | undefined {
  const set = vscode.workspace.getConfiguration(section, null).inspect<T>(key);
  return set?.globalValue ?? set?.defaultValue;
}

export function resolveGitPath(): LocateResult {
  const pathVariable = pathForGit();
  return locateGit({
    override: userValue<string | null>(SECTION, 'git.path'),
    builtIn: userValue<string | string[] | null>('git', 'path'),
    onPath: gitsOnPath(pathVariable, process.platform),
    expand: (value) => configuredGits(value, { home: homedir(), pathVariable, platform: process.platform }),
    exists: isExecutable,
  });
}

/** Each value of the two git path settings that is not looked at, as the user reads it in the log. */
export function ignoredGitPaths(): string[] {
  return [[SECTION, 'git.path'], ['git', 'path']].flatMap(([section, key]) => {
    const set = vscode.workspace.getConfiguration(section, null).inspect<string | string[] | null>(key as string);
    const name = `${section}.${key}`;
    const listed = (value: string | string[] | null | undefined) => (Array.isArray(value) ? value : [value]).filter((each): each is string => typeof each === 'string' && each !== '');
    return [
      ...[...listed(set?.workspaceValue), ...listed(set?.workspaceFolderValue)]
        .map((value) => `Ignored ${name} "${value}": the settings of a workspace do not choose the git program.`),
      ...listed(set?.globalValue).filter((value) => isRelativeGit(value, homedir(), process.platform))
        .map((value) => `Ignored ${name} "${value}": it is a relative path.`),
    ];
  });
}

/** `PATH` as git is looked up in it. */
function pathForGit(): string {
  // As VS Code's own Git extension: an entry of PATH inside a folder that is not trusted yet is passed over.
  const untrusted = vscode.workspace.isTrusted ? [] : (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  return (process.env.PATH ?? '').split(delimiter)
    .filter((entry) => !untrusted.some((folder) => isWithin(folder, entry))).join(delimiter);
}

/**
 * Report a resolution failure with the setting to change, not just "git not found"
 * (REQ-ARC-022 wants it actionable). One notification, never one per repository.
 */
/** The extension did not start, because git was not found: when git can be found now, says so and offers to start it. */
export async function offerStart(): Promise<void> {
  if (!resolveGitPath().found) return;
  const reload = vscode.l10n.t('Reload Window');
  if (await safeWindow.showInformationMessage(vscode.l10n.t('GongJuBao did not start, because git was not found. Git is found now that the workspace is trusted. Reload the window to start GongJuBao.'), reload) === reload) {
    await vscode.commands.executeCommand('workbench.action.reloadWindow');
  }
}

export async function reportResolutionFailure(reason: Message): Promise<void> {
  const openSettings = vscode.l10n.t('Open Settings');
  const choice = await safeWindow.showErrorMessage(localise(reason), openSettings);
  if (choice === openSettings) {
    await vscode.commands.executeCommand('workbench.action.openSettings', 'gongjubao.git.path');
  }
}
