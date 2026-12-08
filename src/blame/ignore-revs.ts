import * as vscode from 'vscode';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { addRevision, ignoredRevisions } from '../core/blame/ignore-revs';
import { configuredIgnoreRevs, moveDetection, type BlameOptions } from '../core/blame/blame';
import { containedPath } from '../core/git/containment';
import { refuseWhenUntrusted } from '../git/operations';
import type { GitExecutor } from '../git/executor';
import { safeWindow } from '../notify/messages';
import { read, readMigrated } from '../settings';
import { blameDetectMoves } from '../core/renamed-settings';

/**
 * The ignore-revs file of a repository (REQ-BLM-006, REQ-BLM-034).
 *
 * One place says which file it is, for the three that use it: blame passes it to git, the Log
 * and the History mark the commits it lists, and *Add to Ignore-Revs File* appends to it.
 */

const DEFAULT_FILE = '.git-blame-ignore-revs';

/**
 * `blame.ignoreRevsFile` as a path inside the repository: `undefined` when unset, `null` when it
 * names a file this extension will not touch (absolute, `~`, outside the root, in `.git`).
 */
async function configured(git: Pick<GitExecutor, 'configValues'>, root: string): Promise<string | null | undefined | false> {
  const value = configuredIgnoreRevs(await git.configValues(root, 'blame.ignoreRevsFile'));
  if (value === undefined || value === false) return value;
  // git expands `~/` in a path value; read as relative it would name a folder called `~` here.
  return value.startsWith('~') ? null : containedPath(value);
}

/**
 * REQ-BLM-011's session list: the revisions every blame in the window passes over, the editor's
 * annotations and the comparison views' strips alike.
 */
let hidden: readonly string[] = [];
const changed = new vscode.EventEmitter<void>();

/**
 * Fired when what a blame passes over may have changed: the session list, the ignore-revs file written
 * by *Add to Ignore-Revs File*, or a `blame.*` setting that changes git's arguments. Each view that
 * shows blame asks again.
 */
export const onDidChangeBlameOptions = changed.event;
export const blameOptionsChanged = (): void => changed.fire();

/** The session list, and changes to it; each change that changes it fires `onDidChangeBlameOptions`. */
export const sessionHidden = {
  list: (): readonly string[] => hidden,
  add(hashes: readonly string[]): boolean {
    const fresh = hashes.filter((hash) => !hidden.includes(hash));
    if (fresh.length === 0) return false;
    hidden = [...hidden, ...fresh];
    changed.fire();
    return true;
  },
  clear(): boolean {
    if (hidden.length === 0) return false;
    hidden = [];
    changed.fire();
    return true;
  },
};

/**
 * The options of **every** blame this extension runs (REQ-BLM-005, REQ-BLM-006, REQ-BLM-011, REQ-BLM-034):
 * the editor's annotations and the side-by-side, three-pane and merge views' strips. One function, so no caller
 * can leave out the ignore-revs file or the session list again.
 */
export async function blameOptions(git: Pick<GitExecutor, 'configValues'>, root: string): Promise<BlameOptions> {
  return {
    ignoreWhitespace: read<boolean>('blame.ignoreWhitespace') ?? false,
    ...moveDetection(readMigrated<string>('blame.detectMoves', blameDetectMoves)),
    ignoreRevsFile: await ignoreRevsFile(git, root),
    hidden: [...hidden],
  };
}

/**
 * Which ignore-revs file blame passes, if any (REQ-BLM-006).
 *
 * Always, as git's own config says (there is no `blame.useIgnoreRevsFile` setting). `git config blame.ignoreRevsFile ""` is git's way to name no file, and
 * turns off the `.git-blame-ignore-revs` this looks for too (measured on git 2.56: the key reads back
 * empty, exit 0, and `git blame` runs as without it).
 *
 * `blame.ignoreRevsFile` from git config first, then an auto-detected `.git-blame-ignore-revs`
 * at the root. **Existence is checked before the flag is passed**, because pointing
 * `--ignore-revs-file` at a missing file is fatal — `fatal: could not open object name list` —
 * and blame would fail entirely in every repository that has not got one.
 */
export async function ignoreRevsFile(git: Pick<GitExecutor, 'configValues'>, root: string): Promise<string | null> {
  const named = await configured(git, root);
  if (named === false) return null;
  for (const candidate of [named, DEFAULT_FILE]) {
    if (!candidate) continue;
    try {
      await vscode.workspace.fs.stat(vscode.Uri.file(`${root}/${candidate}`));
      return candidate;
    } catch {
      // Not there. Try the next candidate; a configured-but-absent file is a repository
      // mistake to report elsewhere, not a reason to break blame here.
    }
  }
  return null;
}

/** REQ-BLM-034: the commits blame ignores through the file, for the Log's and History's mark. */
export async function ignoredIn(git: Pick<GitExecutor, 'configValues'>, root: string): Promise<ReadonlySet<string>> {
  const file = await ignoreRevsFile(git, root);
  if (!file) return new Set();
  try {
    return ignoredRevisions(await readFile(join(root, file), 'utf8'));
  } catch {
    return new Set();
  }
}

/**
 * Where an append may go: the file's real path, when it and its folder resolve inside the
 * repository and outside `.git`. A committed symbolic link is the repository's choice, not the
 * user's, and must not turn "add a line here" into a write somewhere else on the machine.
 */
async function writablePath(root: string, file: string): Promise<string | null> {
  const realRoot = await realpath(root);
  const target = join(root, file);
  let real: string;
  try {
    real = await realpath(target);
  } catch {
    try {
      real = join(await realpath(dirname(target)), file.split('/').pop()!);
    } catch {
      return null;
    }
  }
  return containedPath(relative(realRoot, real).split('\\').join('/')) === null ? null : real;
}

/**
 * REQ-BLM-034: append commits to the ignore-revs file — git's `blame.ignoreRevsFile` when it is
 * set, `.git-blame-ignore-revs` at the root otherwise, created when missing. One full hash per
 * line, everything already there kept, no hash written twice. Resolves to whether the file
 * changed, so the caller re-runs what it feeds.
 */
export async function addToIgnoreRevsFile(git: GitExecutor, root: string, hashes: readonly string[]): Promise<boolean> {
  // A file written in the working tree without git, so `GitExecutor`'s trust gate never sees it.
  if (refuseWhenUntrusted('Add to Ignore-Revs File')) return false;
  const named = await configured(git, root);
  const file = named === undefined || named === false ? DEFAULT_FILE : named;
  const real = file === null ? null : await writablePath(root, file);
  if (file === null || real === null) {
    void safeWindow.showWarningMessage(vscode.l10n.t(
      'The ignore-revs file git names is not inside this repository, so nothing was written. Set blame.ignoreRevsFile to a file in the repository, or unset it to use {0}.',
      DEFAULT_FILE));
    return false;
  }

  const full: string[] = [];
  for (const hash of hashes) {
    const resolved = (await git.textOrNull(
      ['rev-parse', '--verify', '--quiet', '--end-of-options', `${hash}^{commit}`], { cwd: root }))?.trim();
    if (resolved) full.push(resolved);
  }
  if (full.length === 0) return false;

  let text = '';
  try {
    text = await readFile(real, 'utf8');
  } catch (error) {
    // Missing is the ordinary first time; anything else (a folder by that name, no permission)
    // must not be overwritten with a fresh file.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      void safeWindow.showWarningMessage(vscode.l10n.t('Could not read {0}, so nothing was written: {1}.', file, String(error)));
      return false;
    }
  }
  const before = text;
  for (const hash of full) text = addRevision(text, hash).text;
  if (text === before) {
    void safeWindow.showInformationMessage(vscode.l10n.t('Already in {0}.', file));
    return false;
  }
  await writeFile(real, text, 'utf8');
  changed.fire();
  void safeWindow.showInformationMessage(
    vscode.l10n.t('Added to {0}. Blame skips these commits; commit the file to share it.', file),
    vscode.l10n.t('Open File'),
  ).then((choice) => { if (choice) void vscode.window.showTextDocument(vscode.Uri.file(real)); });
  if (named === false) {
    void safeWindow.showInformationMessage(vscode.l10n.t(
      'Blame does not use {0} while git\'s blame.ignoreRevsFile is set empty.', file));
  }
  return true;
}
