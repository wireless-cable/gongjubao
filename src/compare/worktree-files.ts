import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { READ_NO_FOLLOW, workingEntry } from '../git/working-tree';
import type { ChangedFile } from '../core/log/files';
import { parseWorktreeFiles, worktreeChanges, worktreeFilesArgs, WorktreeListingError, WORKTREE_FILE_LIMIT } from '../core/compare/worktree';

interface Git {
  run(args: string[], options: { cwd: string; onStdout?: (chunk: string) => void }): Promise<{ exitCode: number; stderr: string }>;
}

/** How many files are statted or hashed at once. */
const SLOTS = 32;

/**
 * One comparison's content hashes, by absolute path (REQ-DIF-125). An entry holds while the file's size,
 * modification and change times and inode stay the same, so a refresh only stats; a path no longer listed is dropped.
 */
export class WorktreeHashes {
  private readonly known = new Map<string, { key: string; hash: string }>();

  get(file: string, info: Stats): string | undefined {
    const entry = this.known.get(file);
    return entry?.key === keyOf(info) ? entry.hash : undefined;
  }

  set(file: string, info: Stats, hash: string): void {
    this.known.set(file, { key: keyOf(info), hash });
  }

  /** Keeps only `files`, the paths the last listing read. */
  keep(files: ReadonlySet<string>): void {
    for (const file of this.known.keys()) if (!files.has(file)) this.known.delete(file);
  }

  get size(): number {
    return this.known.size;
  }
}

const keyOf = (info: Stats): string => `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`;

/** `work` over `items`, at most `slots` at once: a slow item holds one slot, not a whole batch. */
async function pool<T>(items: readonly T[], slots: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await work(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(slots, items.length) }, worker));
}

/**
 * What is compared at `path` of the worktree at `root`: a symbolic link's own target path (its bytes), or a regular
 * file's size. Undefined for anything else: a FIFO or a device would block or never end when read, a submodule is a
 * folder, and behind a folder that a link takes out of the worktree git has no file.
 */
export async function comparedEntry(root: string, path: string): Promise<{ link: Buffer } | { size: number } | undefined> {
  const at = workingEntry(root, path);
  if (at === null) return undefined;
  if ('link' in at) return { link: at.bytes };
  const info = await lstat(at.file).catch(() => undefined);
  return info?.isFile() ? { size: info.size } : undefined;
}

/**
 * A regular file's content hash, or undefined for anything else or what cannot be read. Opened first, then
 * `fstat`ed: a file swapped for a FIFO after it was listed is not read (`O_NONBLOCK` keeps the open itself from
 * waiting for a writer), and not through a link put there meanwhile.
 */
async function hashOf(file: string, hashes: WorktreeHashes): Promise<string | undefined> {
  const handle = await open(file, READ_NO_FOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile()) return undefined;
    const known = hashes.get(file, info);
    if (known !== undefined) return known;
    const sha = createHash('sha1');
    // Streamed: a file of any size is hashed without being held in memory.
    for await (const chunk of handle.createReadStream({ autoClose: false })) sha.update(chunk as Buffer);
    const hash = sha.digest('hex');
    hashes.set(file, info, hash);
    return hash;
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** One side's listed paths, with the size of each that is a regular file, or what a symbolic link is known by. */
async function side(git: Git, root: string, folder: string | undefined, limit: number): Promise<Map<string, number | string>> {
  let out = '';
  const result = await git.run(worktreeFilesArgs(folder), { cwd: root, onStdout: (chunk) => (out += chunk) });
  if (result.exitCode !== 0) throw new WorktreeListingError(root, { stderr: result.stderr, exitCode: result.exitCode });
  const paths = parseWorktreeFiles(out);
  if (paths.length > limit) throw new WorktreeListingError(root, { count: paths.length, limit });
  const sizes = new Map<string, number | string>();
  await pool(paths, SLOTS, async (path) => {
    const entry = await comparedEntry(root, path);
    if (entry) sizes.set(path, 'link' in entry ? `link:${entry.link.toString('hex')}` : entry.size);
  });
  return sizes;
}

/**
 * REQ-DIF-125: what differs between `folder` (or the repository) in the worktree at `theirs` and in this one at
 * `ours`, from both disks. Two files of different sizes differ without being read; files of one size are hashed.
 * A symbolic link is compared by its target path, as git does, and differs from every file.
 * A failing `ls-files`, or a side over `limit` paths, rejects with a `WorktreeListingError`.
 */
export async function worktreeDiff(
  git: Git, ours: string, theirs: string, folder: string | undefined, hashes: WorktreeHashes, limit = WORKTREE_FILE_LIMIT,
): Promise<ChangedFile[]> {
  const [left, right] = await Promise.all([side(git, theirs, folder, limit), side(git, ours, folder, limit)]);
  const signed = [new Map<string, string>(), new Map<string, string>()] as const;
  const both = [...left.keys()].filter((path) => right.has(path));
  const read = new Set<string>();
  await pool(both, SLOTS, async (path) => {
    const [there, here] = [left.get(path), right.get(path)];
    if (there !== here) {
      signed[0].set(path, 'size:left');
      signed[1].set(path, 'size:right');
      return;
    }
    // Two links with one target path.
    if (typeof there === 'string') return;
    const files = [join(theirs, path), join(ours, path)] as const;
    files.forEach((file) => read.add(file));
    const [a, b] = await Promise.all(files.map((file) => hashOf(file, hashes)));
    // A side that is no longer a regular file reads as absent there.
    if (a !== undefined) signed[0].set(path, a);
    if (b !== undefined) signed[1].set(path, b);
  });
  hashes.keep(read);
  for (const path of left.keys()) if (!right.has(path)) signed[0].set(path, '');
  for (const path of right.keys()) if (!left.has(path)) signed[1].set(path, '');
  return worktreeChanges(signed[0], signed[1]);
}
