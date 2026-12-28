/**
 * What the Stashes tab shows of a stash (REQ-SHV-009): its files, its age and its name. Pure.
 *
 * A stash is a commit with two or three parents: the commit it was made on, the index, and the untracked files when it
 * holds any.
 */

import type { ChangeStatus } from '../changes/decoration';
import { redactUrls } from '../git/redact';
import { message, type Message } from '../l10n/message';
import { shownText } from '../l10n/shown';
import { NOT_DRAWN_IN_TEXT } from '../review/quote';
import { parseNameStatus } from '../log/files';

export interface StashFile {
  path: string;
  status: ChangeStatus;
  /** A renamed file's path in the stash's base. */
  originalPath?: string;
  /** The stash's index had a change of the file too. */
  staged: boolean;
  /** The file was unversioned, so it is in the stash's third parent. */
  untracked: boolean;
}

/** A stash's parents and files. `untracked` is null for a stash without unversioned files. */
export interface StashContent { base: string; index: string; untracked: string | null; files: StashFile[] }

/** The stash's parents, on one line after its own hash. */
export const stashParentsArgs = (sha: string): string[] => ['rev-list', '--parents', '-n', '1', '--end-of-options', sha];

/** The stashed working tree against the stash's base, with renames. */
export const stashFilesArgs = (base: string, sha: string): string[] =>
  ['diff-tree', '-r', '-M', '-z', '--no-commit-id', '--name-status', '--end-of-options', base, sha];

/** The files the stash's index had changed. */
export const stashStagedArgs = (base: string, index: string): string[] =>
  ['diff-tree', '-r', '-z', '--no-commit-id', '--no-renames', '--name-only', '--end-of-options', base, index];

export const stashUntrackedArgs = (untracked: string): string[] => ['ls-tree', '-r', '-z', '--name-only', '--full-tree', '--end-of-options', untracked];

const STATUS: Record<string, ChangeStatus> = { A: 'added', D: 'deleted', R: 'renamed', C: 'copied' };

/** The files by path, from the three commands' output. */
export function stashFilesFrom(nameStatus: string, staged: string, untracked: string): StashFile[] {
  const inIndex = new Set(staged.split('\0'));
  const files: StashFile[] = parseNameStatus(nameStatus).map((file) => ({
    path: file.path, status: STATUS[file.status.charAt(0)] ?? 'modified', ...(file.from !== undefined ? { originalPath: file.from } : {}),
    staged: inIndex.has(file.path), untracked: false,
  }));
  for (const path of untracked.split('\0').filter(Boolean)) files.push({ path, status: 'unversioned', staged: false, untracked: true });
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long ago a stash was made, short enough for the row's end. */
export function stashAge(date: string, now: number): Message {
  const age = now - Date.parse(date);
  if (Number.isNaN(age)) return message('');
  if (age < MINUTE) return message('now');
  if (age < 60 * MINUTE) return message('{0} min', Math.floor(age / MINUTE));
  if (age < DAY) return message('{0} h', Math.floor(age / (60 * MINUTE)));
  const days = Math.floor(age / DAY);
  if (days < 14) return message('{0} {0,choice,1#day|2#days}', days);
  if (days < 61) return message('{0} weeks', Math.floor(days / 7));
  if (days < 730) return message('{0} months', Math.floor(days / 30.44));
  return message('{0} years', Math.floor(days / 365.25));
}

/** The stash as a side of a comparison: the first line of its message, cut to 40 characters. */
export function stashTitle(text: string): string {
  return `Stash “${shownText(redactUrls(text.split('\n')[0] ?? ''), 40, NOT_DRAWN_IN_TEXT)}”`;
}
