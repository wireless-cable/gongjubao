import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { isInsideRepository } from '../core/git/containment';
import { isWithin } from '../core/workspace/paths';

/**
 * Where a write to `root/contained` lands on disk, or `null` when that is outside the repository.
 *
 * `isInsideRepository` (`src/core/git/containment.ts`) says what a path *means*; this says
 * where the disk takes it. It lives here and not beside it because the webview bundle compiles
 * that file in a browser context, where `node:fs` does not exist. A symlink is an ordinary tree entry, so a repository can
 * carry `lnk -> /somewhere` in one commit and `lnk/evil.txt` in another: contained by name,
 * outside by `realpath`. Measured: a plain `fs` write of `root/lnk/evil.txt` created the
 * file in `/somewhere`, where `git restore` refused. The resolved path goes back through
 * `isInsideRepository`, so a link into `.git` fails the same rule, and a file that does not
 * exist yet is judged by its parent. Returns `target` as given, never the resolved path, so a
 * link that stays inside still writes where the user sees it.
 *
 * Synchronous on purpose: the merge editor's Save answers a modal and then writes in the same
 * tick, and IT-CNF-017 reads the file as soon as the dialog is answered. An awaited realpath
 * puts a tick between the two, and the typed-result case sees the old file. Three stat calls on the extension host cost less than a race.
 */
export function containedOnDisk(root: string, contained: string): string | null {
  const target = join(root, contained);
  try {
    let real: string;
    try {
      real = realpathSync(target);
    } catch {
      real = join(realpathSync(dirname(target)), basename(target));
    }
    return isInsideRepository(relative(realpathSync(root), real)) ? target : null;
  } catch {
    return null;
  }
}

/**
 * Whether a write to `file`, a file the extension edits with a plain write (an ignore file, the hidden list),
 * would follow a symbolic link: `file` is one, or its folder resolves outside `base`. A tracked
 * `.gitignore` linked to `~/.bashrc` took Add to .gitignore's line before. A folder that does not exist yet
 * is made inside `base`, so it does not count.
 */
export function followsLink(base: string, file: string): boolean {
  try {
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
    return !isWithin(realpathSync(base), realpathSync(dirname(file)));
  } catch {
    return false;
  }
}
