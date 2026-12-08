/**
 * File-status badges and colours (REQ-CMT-011).
 *
 * Colour is never the sole carrier: every status also has a one- or two-character badge,
 * so the tree stays readable with colours disabled, under a High Contrast theme, and to
 * anyone who cannot separate the hues.
 *
 * The letters are git's own where git has one — M, A, D, R, C, U, ?, ! — because a user
 * who reads `git status` already knows them.
 */

export type ChangeStatus =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'unversioned'
  | 'ignored'
  | 'conflicted'
  | 'missing';

interface StatusDecoration {
  /** One or two characters. VS Code's `FileDecoration.badge` allows no more. */
  badge: string;
  /** A theme colour id, so the palette follows the user's theme rather than being fixed. */
  colour: string;
  /** Spoken by a screen reader, and the tooltip. */
  label: string;
}

export const DECORATIONS: Record<ChangeStatus, StatusDecoration> = {
  modified: { badge: 'M', colour: 'gitDecoration.modifiedResourceForeground', label: 'Modified' },
  added: { badge: 'A', colour: 'gitDecoration.addedResourceForeground', label: 'Added' },
  deleted: { badge: 'D', colour: 'gitDecoration.deletedResourceForeground', label: 'Deleted' },
  renamed: { badge: 'R', colour: 'gitDecoration.renamedResourceForeground', label: 'Renamed' },
  copied: { badge: 'C', colour: 'gitDecoration.renamedResourceForeground', label: 'Copied' },
  unversioned: { badge: '?', colour: 'gitDecoration.untrackedResourceForeground', label: 'Unversioned' },
  ignored: { badge: '!', colour: 'gitDecoration.ignoredResourceForeground', label: 'Ignored' },
  conflicted: { badge: 'U', colour: 'gitDecoration.conflictingResourceForeground', label: 'Merged with Conflicts' },
  // Deleted from the filesystem but still in the index — recoverable, unlike a staged
  // delete, so it must not read the same.
  missing: { badge: 'D!', colour: 'gitDecoration.deletedResourceForeground', label: 'Deleted from filesystem' },
};

export function decorate(status: ChangeStatus): StatusDecoration {
  return DECORATIONS[status];
}

/**
 * REQ-EDT-021: whether a file's status marks the directories above it, so a collapsed tree
 * still says where to look. Ignored files do not: an ignored file deep in a tree is not news
 * about its directories (REQ-EDT-022).
 */
export function propagates(status: ChangeStatus): boolean {
  return status !== 'ignored';
}

