import * as vscode from 'vscode';
import { parseProtectedPatterns, skippedPatternMessage } from './core/sync/push';
import type { Message } from './core/l10n/message';
import type { OldValue } from './core/renamed-settings';

export const SECTION = 'gongjubao';

/**
 * Reads extension settings.
 *
 * Every read goes to `workspace.getConfiguration` at the point of use rather than to a
 * cached snapshot, which is what makes a changed setting take effect without a window
 * reload (REQ-SET-011). Nothing here shadows a setting git owns (REQ-SET-012): those are
 * read from `git config` by the git layer.
 */
export function read<T>(key: string, scope?: vscode.ConfigurationScope): T {
  const config = vscode.workspace.getConfiguration(SECTION, scope ?? null);
  const value = config.get<T>(key);
  if (value === undefined) {
    // Every setting is declared with a default (REQ-SET-001), so this means the key is
    // misspelled at the call site — a bug worth surfacing rather than defaulting away.
    throw new Error(`Setting "${SECTION}.${key}" is not declared in contributes.configuration`);
  }
  return value;
}

/**
 * The scope a `resource` setting is read with for one repository: its root, so a value
 * set on the workspace folder that holds it applies. A read with no scope takes the workspace's value only.
 */
export const folderScope = (repository: { readonly root: string }): vscode.Uri => vscode.Uri.file(repository.root);

/**
 * An undeclared key's values in the user and workspace settings. Read with no scope, so a
 * folder's value is not among them; `autoFetch.enabled` was window-scoped and never read per folder.
 */
export function leftovers(key: string): unknown[] {
  const set = vscode.workspace.getConfiguration(SECTION).inspect(key);
  return [set?.globalValue, set?.workspaceValue];
}

/**
 * A setting that replaced older ones: while the user has set no value of `key` (user, workspace or
 * folder), what `legacy` makes of the old keys' values (`src/core/renamed-settings.ts`), else `read(key)`.
 */
export function readMigrated<T>(key: string, legacy: (old: OldValue) => T | undefined, scope?: vscode.ConfigurationScope): T {
  const config = vscode.workspace.getConfiguration(SECTION, scope ?? null);
  const set = config.inspect(key);
  const userSet = set !== undefined && [set.globalValue, set.workspaceValue, set.workspaceFolderValue].some((value) => value !== undefined);
  if (!userSet) {
    const migrated = legacy((oldKey) => config.get(oldKey));
    if (migrated !== undefined) return migrated;
  }
  return read<T>(key, scope);
}

/**
 * `gongjubao.protectedBranches`, compiled and with the broken entries dropped
 * (REQ-SYN-033).
 *
 * Four surfaces read this setting — push, rebase, cherry-pick and the branches popup —
 * and each spelled the parse itself. A pattern that one of them accepted and another
 * skipped would gate force push and not gate rebase, which is the kind of disagreement
 * nobody reports because each surface looks right on its own.
 *
 * `onSkipped` is how push reports a broken pattern on its own line; the surfaces that
 * only consult the list stay silent, because saying it four times per branch operation
 * is how a real warning gets ignored.
 */
export function protectedBranchPatterns(scope: vscode.Uri, onSkipped?: (message: Message) => void): string[] {
  const { valid, invalid } = parseProtectedPatterns(read<string[]>('protectedBranches', scope) ?? []);
  if (onSkipped) for (const problem of invalid) onSkipped(skippedPatternMessage(problem));
  return valid;
}

/** Fires when any `gongjubao.*` setting changes, so views can re-read and re-render. */
export function onDidChange(
  listener: (event: vscode.ConfigurationChangeEvent) => void,
): vscode.Disposable {
  return vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration(SECTION)) listener(event);
  });
}
