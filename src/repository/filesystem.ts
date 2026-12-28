import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import type { DirectoryEntry, FileSystemPort } from '../core/repository/discovery';
import { sharedStore } from '../core/repository/gitdir';

/** What `readRegular` found: the text, a file over the limit, or nothing that is read. */
type FileRead = { readonly text: string } | { readonly large: readonly [mtimeMs: number, size: number] } | { readonly none: 'missing' | 'special' };

/**
 * The text of a file of the git directory, up to `limit` bytes. The repository can come from anywhere: a named pipe or a
 * device in the place of the file is not read, as that could hold the extension host for ever or fill its memory.
 */
function readRegular(path: string, limit: number, flags = 0): FileRead {
  let file: number | undefined;
  try {
    // Without O_NONBLOCK the open of a named pipe waits for a writer. Windows does not have the flag.
    file = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | flags);
    const is = fstatSync(file);
    if (!is.isFile()) return { none: 'special' };
    const parts: Buffer[] = [];
    // The size is not the bound: a file of `/proc` says 0.
    for (let left = limit; left >= 0;) {
      const part = Buffer.allocUnsafe(64 * 1024);
      const read = readSync(file, part);
      if (read === 0) return { text: Buffer.concat(parts).toString('utf8') };
      parts.push(part.subarray(0, read));
      left -= read;
    }
    return { large: [is.mtimeMs, is.size] };
  } catch (error) {
    return { none: ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') ? 'missing' : 'special' };
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

/** More than any configuration, pointer or list that git keeps there. */
const GIT_FILE_MAX = 32 * 1024 * 1024;
/** More than a `git-rebase-todo` of some ten thousand commits. */
const OPERATION_FILE_MAX = 4 * 1024 * 1024;

/**
 * A file of the operation in progress, for a comparison of two moments: its text, its time and size when it is very large, and
 * null when there is none. Git makes no link here, so one is not followed.
 */
export function operationFile(path: string): string | null {
  const read = readRegular(path, OPERATION_FILE_MAX, constants.O_NOFOLLOW ?? 0);
  if ('text' in read) return read.text;
  if ('large' in read) return JSON.stringify(read.large);
  return read.none === 'missing' ? null : 'not a file';
}

/** The text of a file that the extension changes: '' when there is no file yet, and null for what must not be written over. */
export function textToChange(path: string): string | null {
  const read = readRegular(path, GIT_FILE_MAX);
  return 'text' in read ? read.text : 'none' in read && read.none === 'missing' ? '' : null;
}

/** The real filesystem behind the discovery port. */
export const nodeFileSystem: FileSystemPort = {
  readDirectory(path: string): DirectoryEntry[] {
    return readdirSync(path, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
      isFile: entry.isFile(),
      isSymbolicLink: entry.isSymbolicLink(),
    }));
  },
  readFile(path: string): string | null {
    const read = readRegular(path, GIT_FILE_MAX);
    return 'text' in read ? read.text : null;
  },
  exists(path: string): boolean {
    return existsSync(path);
  },
};

/**
 * The path with symlinks resolved, or the path itself when the disk will not say.
 *
 * Here rather than in the manager because UT-ARC-041's writer scan reads an import of
 * `node:fs` beside a write-method call as a file writer, and the manager writes its registry.
 */
export function realPathOrSelf(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}


/**
 * A repository's `store` (REQ-SYN-013): `sharedStore` of its `commonDir` with symbolic links resolved. A
 * folder opened through a link has `<link>/.git` while git writes the real path into a worktree's pointer, so without the
 * realpath the two worktrees of one repository got two keys and fetched side by side.
 */
export async function storeOf(commonDir: string): Promise<string> {
  return sharedStore(await realPathOrSelf(commonDir));
}
