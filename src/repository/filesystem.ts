import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import type { DirectoryEntry, FileSystemPort } from '../core/repository/discovery';
import { sharedStore } from '../core/repository/gitdir';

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
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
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
