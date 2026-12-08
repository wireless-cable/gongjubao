import { readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { MAX_THEME_FILE_BYTES, type ThemeContribution } from '../core/theme/token-theme';
import { containedOnDisk } from '../git/working-tree';

/**
 * Reading what installed extensions contribute — theme files, their labels, grammar files — from
 * disk, with the extension list passed in rather than read from `vscode`, so a companion that
 * serves the same files from another side can reuse it (WSL companion, step 1).
 */

/** What is used of an installed extension: where it is and its manifest. */
export interface InstalledExtension {
  readonly extensionPath: string;
  readonly packageJSON: unknown;
}

/**
 * A file under `root`, read only when it is inside it by name and on disk and not larger
 * than the cap; null otherwise. Shared by the theme and the grammar registry.
 */
/** Whether `relative` stays inside `root` on disk, symlinks resolved; for the companion's theme includes. */
export function containedInExtension(root: string, relative: string): boolean {
  return containedOnDisk(root, relative) !== null;
}

export function readExtensionFile(root: string, path: string): string | null {
  const rel = relative(root, path);
  if (containedOnDisk(root, rel) === null) return null;
  try {
    if (statSync(path).size > MAX_THEME_FILE_BYTES) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** `%key%` in a built-in's manifest, resolved from its `package.nls.json`. */
function localised(extensionPath: string, value: string): string {
  const key = /^%(.+)%$/.exec(value)?.[1];
  if (!key) return value;
  try {
    const table = JSON.parse(readExtensionFile(extensionPath, join(extensionPath, 'package.nls.json')) ?? '{}') as Record<string, unknown>;
    const found = table[key];
    return typeof found === 'string' ? found : typeof (found as { message?: unknown })?.message === 'string' ? (found as { message: string }).message : value;
  } catch {
    return value;
  }
}

/** Every `contributes.themes` entry of these extensions, built-ins included. */
export function contributions(extensions: readonly InstalledExtension[]): ThemeContribution[] {
  return extensions.flatMap((extension) => {
    const themes = (extension.packageJSON as { contributes?: { themes?: unknown } })?.contributes?.themes;
    if (!Array.isArray(themes)) return [];
    return themes.flatMap((theme: Record<string, unknown>) => {
      if (typeof theme?.path !== 'string' || typeof theme?.label !== 'string') return [];
      return [{
        extensionPath: extension.extensionPath,
        ...(typeof theme.id === 'string' ? { id: theme.id } : {}),
        label: localised(extension.extensionPath, theme.label),
        uiTheme: typeof theme.uiTheme === 'string' ? theme.uiTheme : 'vs-dark',
        path: theme.path,
      }];
    });
  });
}

/** A contributed grammar's file: its text and the path it was read from, or null. */
export function readGrammarFile(grammar: { readonly extensionPath: string; readonly path: string }): { text: string; path: string } | null {
  const path = join(grammar.extensionPath, grammar.path);
  const text = readExtensionFile(grammar.extensionPath, path);
  return text === null ? null : { text, path };
}
