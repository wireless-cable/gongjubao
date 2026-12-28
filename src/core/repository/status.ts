/**
 * Parsing `git status --porcelain=v2 --branch -z --untracked-files=all`
 * (REQ-GIT-010, REQ-GIT-021).
 *
 * The format was read off git 2.55 rather than from memory. Records are NUL-separated:
 *
 *   # branch.oid <sha> | # branch.head <name> | # branch.upstream <up> | # branch.ab +N -M
 *   1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
 *   2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <score> <path>   followed by <origPath>
 *   u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
 *   ? <path>      ! <path>
 *
 * The rename's original path is its own record, not a tab-separated field — the reason
 * a NUL-delimited parser has to be state-machine shaped rather than a line map.
 */

import { message, type Message } from '../l10n/message';

type FileStatus =
  | 'unmodified' | 'modified' | 'added' | 'deleted' | 'renamed' | 'copied'
  | 'untracked' | 'ignored' | 'unmerged' | 'typechange';

/**
 * The submodule field of a porcelain v2 record — `N...` for an ordinary file, or
 * `S<c><m><u>` where each flag is set or `.`.
 *
 * Captured from real git: a changed submodule pointer reports `1 .M SC.. 160000 …`, mode
 * 160000 being a gitlink. REQ-GIT-032 requires that entry be labelled a submodule
 * pointer rather than shown as a file.
 */
export interface SubmoduleState {
  /** The recorded commit differs from the one checked out. */
  commitChanged: boolean;
  /** The submodule's working tree has modifications. */
  hasModifications: boolean;
  /** The submodule's working tree has untracked files. */
  hasUntracked: boolean;
  /** Where git records a commit at the path, not a file. In neither: a repository in the place of a tracked file. */
  recorded?: { head: boolean; index: boolean };
}

const GITLINK = '160000';

export function parseSubmoduleField(field: string | undefined): SubmoduleState | undefined {
  if (!field || field[0] !== 'S') return undefined;
  return {
    commitChanged: field[1] === 'C',
    hasModifications: field[2] === 'M',
    hasUntracked: field[3] === 'U',
  };
}

/** The submodule state of a `1` or `2` record, whose fields 3 and 4 are the modes in HEAD and in the index. */
function submoduleOf(fields: readonly string[]): SubmoduleState | undefined {
  const state = parseSubmoduleField(fields[2]);
  return state && { ...state, recorded: { head: fields[3] === GITLINK, index: fields[4] === GITLINK } };
}

export interface FileEntry {
  /** Repository-relative, as git reports it. */
  path: string;
  /** For a rename or copy, where it came from. */
  originalPath?: string;
  /** The index (staged) side of the XY pair. */
  staged: FileStatus;
  /** The working-tree (unstaged) side of the XY pair. */
  unstaged: FileStatus;
  /** Similarity score for a rename or copy, 0–100. */
  score?: number;
  /** Present when the entry is a submodule pointer, not a file (REQ-GIT-032). */
  submodule?: SubmoduleState;
  /**
   * The raw two-letter code from an unmerged record, e.g. `UU`, `AA`, `DU` (REQ-CNF-002).
   *
   * Kept because it is the only thing that distinguishes a content conflict from an add/add
   * or a delete/modify, and REQ-CNF-002 forbids presenting the latter two as ordinary
   * content conflicts — the three-way text merge does not apply to them.
   */
  conflict?: string;
}

interface BranchInfo {
  oid: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** HEAD is a commit, not a branch. */
  detached: boolean;
}

export interface WorkingTreeStatus {
  branch: BranchInfo;
  entries: FileEntry[];
}

const CODE: Record<string, FileStatus> = {
  '.': 'unmodified',
  M: 'modified',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
  T: 'typechange',
  U: 'unmerged',
};

const toStatus = (code: string | undefined): FileStatus => CODE[code ?? '.'] ?? 'unmodified';

export const EMPTY_STATUS: WorkingTreeStatus = {
  branch: { oid: null, head: null, upstream: null, ahead: 0, behind: 0, detached: false },
  entries: [],
};

export function parseStatus(records: readonly string[]): WorkingTreeStatus {
  const branch: BranchInfo = { oid: null, head: null, upstream: null, ahead: 0, behind: 0, detached: false };
  const entries: FileEntry[] = [];

  for (let i = 0; i < records.length; i++) {
    const record = records[i] as string;
    if (record === '') continue;

    if (record.startsWith('# branch.')) {
      const [key, ...rest] = record.slice('# branch.'.length).split(' ');
      const value = rest.join(' ');
      if (key === 'oid') branch.oid = value === '(initial)' ? null : value;
      else if (key === 'head') {
        branch.detached = value === '(detached)';
        branch.head = branch.detached ? null : value;
      } else if (key === 'upstream') branch.upstream = value;
      else if (key === 'ab') {
        const match = value.match(/\+(\d+)\s+-(\d+)/);
        if (match) {
          branch.ahead = Number(match[1]);
          branch.behind = Number(match[2]);
        }
      }
      continue;
    }

    const kind = record[0];

    if (kind === '?' || kind === '!') {
      entries.push({
        path: record.slice(2),
        staged: 'unmodified',
        unstaged: kind === '?' ? 'untracked' : 'ignored',
      });
      continue;
    }

    if (kind === '1') {
      const fields = record.split(' ');
      const xy = fields[1] ?? '..';
      const entry: FileEntry = {
        // The path may itself contain spaces, so take everything after field 7.
        path: fields.slice(8).join(' '),
        staged: toStatus(xy[0]),
        unstaged: toStatus(xy[1]),
      };
      const submodule = submoduleOf(fields);
      if (submodule) entry.submodule = submodule;
      entries.push(entry);
      continue;
    }

    if (kind === '2') {
      const fields = record.split(' ');
      const xy = fields[1] ?? '..';
      const score = fields[8] ?? '';
      // The original path is the NEXT record, not a field of this one.
      const originalPath = records[++i] ?? '';
      const similarity = Number(score.slice(1));
      const entry: FileEntry = {
        path: fields.slice(9).join(' '),
        originalPath,
        staged: toStatus(xy[0]),
        unstaged: toStatus(xy[1]),
      };
      if (Number.isFinite(similarity) && similarity > 0) entry.score = similarity;
      const submodule = submoduleOf(fields);
      if (submodule) entry.submodule = submodule;
      entries.push(entry);
      continue;
    }

    if (kind === 'u') {
      const fields = record.split(' ');
      const entry: FileEntry = {
        path: fields.slice(10).join(' '),
        staged: 'unmerged',
        unstaged: 'unmerged',
        // Field 1 is the XY pair. Measured on git 2.55: `UU` both modified, `AA` both added,
        // `DU` deleted by us, `UD` deleted by them.
        conflict: fields[1] ?? '',
      };
      // A conflicted submodule pointer is still a pointer, so it goes to its host.
      const submodule = parseSubmoduleField(fields[2]);
      // Fields 3 to 5 are the modes of the three sides, which stand for the index and HEAD here.
      const recorded = fields.slice(3, 6).includes(GITLINK);
      if (submodule) entry.submodule = { ...submodule, recorded: { head: recorded, index: recorded } };
      entries.push(entry);
    }
  }

  return { branch, entries };
}

export function conflictedEntries(status: WorkingTreeStatus): FileEntry[] {
  return status.entries.filter((entry) => entry.staged === 'unmerged');
}

/**
 * REQ-GIT-032: a gitlink's row says it is a submodule pointer, and what changed in it, in the
 * words `git status` uses for the same three states.
 */
export function submoduleDescription(state: SubmoduleState): Message {
  const parts = [
    ...(state.commitChanged ? [message('new commits')] : []),
    ...(state.hasModifications ? [message('modified content')] : []),
    ...(state.hasUntracked ? [message('untracked content')] : []),
  ];
  return parts.length === 0 ? message('submodule') : message('submodule ({0})', parts);
}
