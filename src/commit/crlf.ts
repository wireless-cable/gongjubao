/**
 * The staged files whose content would introduce CRLF (REQ-CMT-054), read in at most four git runs
 * (the index, the blobs, then `core.autocrlf` and the `eol` attribute only when a file has CRLF)
 * however many files are staged (the reads and why are in `src/core/commit/guards.ts`).
 */

import {
  BLOBS_READ, CrlfScanner, EOL_READ, STAGED_BLOBS_READ, eolLfPaths, stagedBlob, wantsLf,
} from '../core/commit/guards';
import { NulSplitter } from '../core/git/delimited';
import type { GitExecutor } from '../git/executor';

/**
 * The paths of `staged`, in their order, whose stage-0 content holds CRLF while the repository
 * asks for LF. A path git cannot read is left out, as it was when each was read on its own.
 */
export async function crlfOffenders(git: GitExecutor, root: string, staged: readonly string[]): Promise<string[]> {
  if (staged.length === 0) return [];
  const wanted = new Set(staged);
  const blobs = new Map<string, string>();
  // The index is read as a stream and only the staged paths kept: a monorepo's index is never
  // one string here.
  const records = new NulSplitter();
  const keep = (record: string) => {
    const blob = stagedBlob(record, wanted);
    if (blob) blobs.set(blob[0], blob[1]);
  };
  const listed = await git.run(STAGED_BLOBS_READ, { cwd: root, onStdout: (chunk) => records.push(chunk).forEach(keep) });
  records.end().forEach(keep);
  if (listed.exitCode !== 0 || blobs.size === 0) return [];

  const scanner = new CrlfScanner();
  const read = await git.run(BLOBS_READ, {
    cwd: root,
    stdin: [...new Set(blobs.values())].map((oid) => `${oid}\n`).join(''),
    onStdoutBytes: (chunk) => scanner.push(chunk),
  });
  if (read.exitCode !== 0) return [];
  const crlf = staged.filter((path) => scanner.found.has(blobs.get(path) ?? ''));
  if (crlf.length === 0) return [];

  const autocrlf = await git.configValue(root, 'core.autocrlf');
  if (wantsLf({ autocrlf, attributeWantsLf: false })) return crlf;
  const lf = eolLfPaths(await git.text(EOL_READ, { cwd: root, stdin: crlf.map((path) => `${path}\0`).join('') }));
  return crlf.filter((path) => lf.has(path));
}
