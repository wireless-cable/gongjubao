import { closeSync, constants, lstatSync, mkdirSync, openSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { isInsideRepository, isPlainOnWindows } from '../core/git/containment';
import { isWithin } from '../core/workspace/paths';

/** Whether `path` itself is a symbolic link (or a Windows junction), also one that leads nowhere. */
export function isLink(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
  } catch {
    return false;
  }
}

/** Whether something is at `path` itself, a link that leads nowhere too; also when it cannot be told. */
export function isThere(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    // A file stands where a folder of the path should be.
    return (error as NodeJS.ErrnoException).code !== 'ENOTDIR';
  }
}

/**
 * The real path that `path` lands on: the links in the deepest part of it that exists resolved, the names that do not
 * exist yet put after it. Null when a part exists but does not resolve: a link that leads nowhere, which an open for
 * writing would follow and create its target, a loop, or a folder that cannot be read.
 */
export function landing(path: string): string | null {
  const missing: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync(at), ...missing);
    } catch {
      if (dirname(at) === at || isThere(at)) return null;
      missing.unshift(basename(at));
    }
  }
}

/**
 * `root/contained`, or `null` when the disk takes it out of the repository.
 *
 * `isInsideRepository` (`src/core/git/containment.ts`) says what a path *means*; this says
 * where the disk takes it. It lives here and not beside it because the webview bundle compiles
 * that file in a browser context, where `node:fs` does not exist. A symlink is an ordinary tree entry, so a repository can
 * carry `lnk -> /somewhere` in one commit and `lnk/evil.txt` in another: contained by name,
 * outside by `realpath`. Measured: a plain `fs` write of `root/lnk/evil.txt` created the
 * file in `/somewhere`, where `git restore` refused. The resolved path goes back through
 * `isInsideRepository`, so a link into `.git` fails the same rule. A file that does not
 * exist yet is judged by the deepest folder that does, and a link that leads nowhere is refused (`landing`). Returns the
 * path as given, never the resolved one, so a link that stays inside still writes where the user sees it.
 *
 * Synchronous on purpose: the merge editor's Save answers a modal and then writes in the same
 * tick, and IT-CNF-017 reads the file as soon as the dialog is answered. An awaited realpath
 * puts a tick between the two, and the typed-result case sees the old file. Three stat calls on the extension host cost less than a race.
 */
export function containedOnDisk(root: string, contained: string, platform: string = process.platform): string | null {
  if (platform === 'win32' && !isPlainOnWindows(contained)) return null;
  const target = join(root, contained);
  try {
    const real = landing(target);
    return real !== null && isInsideRepository(relative(realpathSync(root), real)) ? target : null;
  } catch {
    return null;
  }
}

/**
 * What git sees at `path` in the working tree of `root`: a symbolic link as its text, else the file to read (which may
 * not exist). A target need not be UTF-8: `bytes` is what the disk has, `link` the text to show. Null for a path that git has nothing at: it is not in the repository, or a link takes its folder out.
 */
export function workingEntry(root: string, path: string, platform: string = process.platform): { readonly link: string; readonly bytes: Buffer } | { readonly file: string } | null {
  const folder = dirname(path);
  if (!isInsideRepository(path) || (platform === 'win32' && !isPlainOnWindows(path))) return null;
  if (folder !== '.' && containedOnDisk(root, folder, platform) === null) return null;
  const file = join(root, path);
  if (!isLink(file)) return { file };
  try {
    const bytes = readlinkSync(file, { encoding: 'buffer' });
    if (platform !== 'win32') return { link: bytes.toString('utf8'), bytes };
    // git stores a link's text with `/` on Windows.
    const link = bytes.toString('utf8').replace(/\\/g, '/');
    return { link, bytes: Buffer.from(link) };
  } catch {
    return null;
  }
}

/** Whether git has a file at `path` in the working tree: a regular file or a symbolic link, not a folder or a pipe. */
export function isFileOrLink(root: string, path: string): boolean {
  try {
    const stat = workingEntry(root, path) === null ? undefined : lstatSync(join(root, path), { throwIfNoEntry: false });
    return stat !== undefined && (stat.isFile() || stat.isSymbolicLink());
  } catch {
    return false;
  }
}

/** Open flags that refuse a symbolic link at the last part of the path; Windows has no such flag. */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
/** For `readFile`: a file that became a link after `workingEntry` saw it is not read. */
export const READ_NO_FOLLOW = constants.O_RDONLY | NO_FOLLOW;

/**
 * `text` written to `file`, its folder made when it is missing. Never through a symbolic link at `file` itself: one that
 * was put there after the caller's check makes the open fail. The folder is the caller's to check (`containedOnDisk`), on
 * the line before this call: a check before an `await` says nothing about the folder that is there now.
 * ponytail: Node has no `openat`, so a folder that is replaced by a link between that check and this call is followed;
 * both are synchronous, one after the other.
 */
export function writeNoFollow(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const handle = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NO_FOLLOW, 0o666);
  try {
    writeFileSync(handle, text, 'utf8');
  } finally {
    closeSync(handle);
  }
}

/**
 * Whether a write to `file`, a file the extension edits with a plain write (an ignore file, the hidden list),
 * would follow a symbolic link: `file` is one, or its folder resolves outside `base`. A tracked
 * `.gitignore` linked to `~/.bashrc` took Add to .gitignore's line before. A folder that does not exist yet
 * is made inside `base`, so it does not count; one that is a link that leads nowhere does.
 */
export function followsLink(base: string, file: string): boolean {
  try {
    const folder = landing(dirname(file));
    return isLink(file) || folder === null || !isWithin(realpathSync(base), folder);
  } catch {
    return true;
  }
}
