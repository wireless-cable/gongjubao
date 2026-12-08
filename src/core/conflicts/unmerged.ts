/**
 * What the index says is still unmerged, read fresh.
 *
 * Not the status snapshot behind the Changes rows: a row can be stale (the file resolved and
 * staged since, then edited again), and Accept Yours/Theirs acting on it would overwrite that work.
 * `git ls-files -u -z -- <paths>` is the index as it is now; a path not in it is not a conflict.
 */

import type { ConflictKind } from './types';

export interface Stage {
  readonly mode: string;
  readonly sha: string;
}

/** Per path, its unmerged stages: 1 base, 2 ours, 3 theirs (any may be missing). */
export type Unmerged = ReadonlyMap<string, Readonly<Partial<Record<1 | 2 | 3, Stage>>>>;

/** `ls-files -u -z` records: `<mode> <sha> <stage>\t<path>`, NUL-terminated. */
export function parseUnmerged(output: string): Unmerged {
  const out = new Map<string, Partial<Record<1 | 2 | 3, Stage>>>();
  for (const record of output.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode, sha, stage] = record.slice(0, tab).split(' ');
    const n = Number(stage);
    if (!mode || !sha || (n !== 1 && n !== 2 && n !== 3)) continue;
    const path = record.slice(tab + 1);
    out.set(path, { ...(out.get(path) ?? {}), [n]: { mode, sha } });
  }
  return out;
}

/** The conflict's kind from the stages it has, which is what git itself goes by. */
export function kindOfStages(stages: Readonly<Partial<Record<1 | 2 | 3, Stage>>>): ConflictKind {
  if (stages[2] && stages[3]) return stages[1] ? 'both-modified' : 'both-added';
  if (stages[3]) return 'deleted-by-you';
  if (stages[2]) return 'deleted-by-them';
  return 'both-deleted';
}

/** A submodule pointer's mode: it cannot be checked out from a stage, only staged by id. */
export const GITLINK = '160000';

/**
 * Conflict markers with whatever label git wrote after them taken off, so a file can be compared
 * with `git merge-file`'s output for the same stages, whose labels are ours (`<<<<<<< ours` where
 * git wrote `<<<<<<< HEAD`). Marker lines are 7 or more of the same character.
 */
export function withoutMarkerLabels(text: string): string {
  return text.replace(/^(<{7,}|>{7,}|\|{7,})(?: .*)?$/gm, '$1');
}
