import { randomBytes } from 'node:crypto';
import { open, readdir, rename, rm, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { IndexStreamSplitter, serialiseIndex, type IndexRecord } from '../core/log/commit-index';

/**
 * The commit index file, read and rewritten without holding it in memory.
 *
 * The file is a header line and then one record per commit with its paths and full message, so on a
 * monorepo it is hundreds of MB (211 MB for 60 000 commits of 25 paths each). Reading it whole to see
 * its header, and again to put new records in front of it, cost 3-4 times its size in heap on every ref
 * move: 842 MB at the first change after a restart, 632 MB at each later one. A remote
 * extension host ran out of its 4 GB that way. Here only the header line, and one 1 MB block at a time,
 * are in memory.
 */
const BLOCK = 1024 * 1024;

/** The file's first line, without its newline, or `null` when the file is missing or unreadable. */
export async function readHeaderLine(path: string): Promise<string | null> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    return null;
  }
  try {
    return await headerOf(handle);
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

/** The first line of an open file, without its newline. */
async function headerOf(handle: FileHandle): Promise<string> {
  const parts: Buffer[] = [];
  let position = 0;
  for (;;) {
    const block = Buffer.allocUnsafe(64 * 1024);
    const { bytesRead } = await handle.read(block, 0, block.length, position);
    if (bytesRead === 0) break;
    const end = block.subarray(0, bytesRead).indexOf(0x0a);
    if (end >= 0) { parts.push(block.subarray(0, end)); break; }
    parts.push(block.subarray(0, bytesRead));
    position += bytesRead;
  }
  return Buffer.concat(parts).toString('utf8');
}

/** Whether process `pid` is running on this machine (EPERM: it is, someone else's). */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * A host that died during a rewrite leaves its `<path>.next.<pid>.<random>` behind.
 * Those of a process that is gone are removed, and the fixed `<path>.next` of 0.11.15 and before. A live window's
 * own file is kept, its rewrite still running.
 */
async function removeStaleNext(path: string): Promise<void> {
  const name = `${basename(path)}.next`;
  const names = await readdir(dirname(path)).catch((): string[] => []);
  for (const other of names) {
    const pid = other.startsWith(`${name}.`) ? Number(other.slice(name.length + 1).split('.')[0]) : NaN;
    // ponytail: a dead host's pid taken by another process keeps its file until that process ends too.
    if (other === name || (Number.isInteger(pid) && pid > 0 && !running(pid))) await rm(join(dirname(path), other), { force: true });
  }
}

/**
 * Replace the file's first line with what `writeHead` writes (a new header line and the records to put first),
 * keeping the rest of the file after it, through `<path>.next.<pid>.<random>` and one rename: a reader sees the old
 * file or the new one, never half of either. The name is this rewrite's own, as two windows can rewrite one file at
 * once. The head is written as it is produced, so a long one is never one string (the
 * records a ref move brought, which a commit over a whole vendored tree makes tens of MB each). Nothing
 * changes when `writeHead` returns false or throws, when there is no file to keep the rest of, or when the file's
 * header is no longer the one read at the start (another window replaced it meanwhile: its rest starts elsewhere).
 */
export async function replaceHeadWith(path: string, writeHead: (target: FileHandle) => Promise<boolean | void>): Promise<boolean> {
  const header = await readHeaderLine(path);
  if (header === null) return false;
  await removeStaleNext(path);
  const next = `${path}.next.${process.pid}.${randomBytes(6).toString('hex')}`;
  let replaced = false;
  try {
    const target = await open(next, 'w');
    try {
      if (await writeHead(target) === false) return false;
      const source = await open(path, 'r');
      try {
        // The rest is copied from this handle, and only when it still starts with the header read before the
        // head was written; another window's rename meanwhile moved where the rest starts (a cut record, measured).
        if (await headerOf(source) !== header) return false;
        // The rest starts after the header's newline; a file that is only a header has no rest.
        let position = Buffer.byteLength(header, 'utf8') + 1;
        const block = Buffer.allocUnsafe(BLOCK);
        for (;;) {
          const { bytesRead } = await source.read(block, 0, BLOCK, position);
          if (bytesRead === 0) break;
          await target.write(block, 0, bytesRead);
          position += bytesRead;
        }
      } finally {
        await source.close();
      }
    } finally {
      await target.close();
    }
    await rename(next, path);
    replaced = true;
    return true;
  } catch (error) {
    // The file went away between the header read and the copy: nothing to keep, as for a missing file.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  } finally {
    if (!replaced) await rm(next, { force: true });
  }
}

/**
 * Where a cancelled build left its file (REQ-LOG-101), read a block at a time: the bytes up to and including
 * the last newline, and how many whole records that is. `resumePoint` did the same over the file read whole, which
 * is the size of the index again in heap. Null for a missing file or one with no header line.
 */
export async function resumePointOf(path: string): Promise<{ bytes: number; records: number } | null> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch {
    return null;
  }
  try {
    let header = true;
    let records = 0;
    let bytes = 0;
    let position = 0;
    const block = Buffer.allocUnsafe(BLOCK);
    for (;;) {
      const { bytesRead } = await handle.read(block, 0, BLOCK, position);
      if (bytesRead === 0) break;
      const read = block.subarray(0, bytesRead);
      for (let at = read.indexOf(0x0a); at >= 0; at = read.indexOf(0x0a, at + 1)) {
        if (header) header = false;
        else records += 1;
        bytes = position + at + 1;
      }
      position += bytesRead;
    }
    return header ? null : { bytes, records };
  } finally {
    await handle.close();
  }
}

/**
 * Records serialised between writes (REQ-PERF-008).
 *
 * The unit of "chunking with yields": 5 000 records is ~4 ms of `JSON.stringify`, an order
 * of magnitude under the requirement's 50 ms line, and each chunk ends in a real `write` so
 * the event loop turns without an artificial `setTimeout` — and git waits for that
 * write through the executor's backpressure.
 */
const SERIALISE_CHUNK = 5_000;

/**
 * Git output gathered between writes, whatever the record count. A commit over a whole vendored tree
 * is one record of tens of MB, so 5 000 records held until the next write could be several such commits at once
 * (a heap held eight of 80 MB each in one batch, then ran out of its 4 GB). A batch is written once
 * either bound is reached, so it holds at most this much and one record.
 */
const SERIALISE_CHARS = 8 * 1024 * 1024;

/**
 * Records from the walk's stdout, written to `handle` a batch at a time with one write in flight while git keeps
 * producing: `push` is the executor's `onStdout`, and the promise it returns (the write before the one it starts)
 * is what makes git wait when a second batch is ready before the first is on disk. `finish` parses the tail, which
 * only a walk that exited cleanly may do, and `settled` waits for every write that started.
 */
export function batchWriter(handle: FileHandle, written: (count: number) => void) {
  const splitter = new IndexStreamSplitter();
  const refused = new AbortController();
  let batch: IndexRecord[] = [];
  let chars = 0;
  let writing: Promise<void> = Promise.resolve();
  const flush = (): Promise<void> => {
    const records = batch;
    batch = [];
    chars = 0;
    const previous = writing;
    writing = (async () => {
      await previous;
      if (records.length === 0) return;
      await handle.write(serialiseIndex(records));
      written(records.length);
    })();
    return previous;
  };
  return {
    push(chunk: string): Promise<void> | undefined {
      batch.push(...splitter.push(chunk));
      if (!splitter.whole) refused.abort();
      chars += chunk.length;
      return batch.length >= SERIALISE_CHUNK || chars >= SERIALISE_CHARS ? flush() : undefined;
    },
    finish(): void {
      batch.push(...splitter.end());
      void flush();
    },
    /** Aborts when `whole` becomes false: the rest of the walk is of no use, and it can be without end. */
    refused: refused.signal,
    /** False when a commit of the walk was not readable or too large, so the file does not hold all of them. */
    whole: (): boolean => splitter.whole,
    settled: (): Promise<void> => writing,
  };
}
